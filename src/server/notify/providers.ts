import { rateLimit } from "../ratelimit";
/** One sender per channel type. A sender returns only if the provider accepted the message. */
import { createHmac } from "node:crypto";
import nodemailer from "nodemailer";
import * as webpush from "web-push";
import { z } from "zod";
import { BRAND } from "../../lib/brand";
import type { AlertPayload, Channel } from "../db/schema";
import { decryptJson } from "../crypto";
import { emailConfigured, env, pushConfigured, smsConfigured } from "../env";
import { safeRequest } from "../engine/http";
import { assertHostAllowed } from "../engine/ssrf";
import { alertEmail, colourInt, facts, lead, links, smsText, subject } from "./templates";

/** `permanent` means retrying can't help: a bad number, a revoked webhook, missing setup. */
export class SendError extends Error {
  constructor(message: string, public permanent = false, public retryAfterSeconds?: number) { super(message); }
}

const hostIn = (hosts: string[]) => (u: string) => {
  try { const x = new URL(u); return x.protocol === "https:" && !x.port && hosts.some((h) => x.hostname === h || (h.startsWith(".") && x.hostname.endsWith(h))); } catch { return false; }
};
export const discordUserId = z.string().trim().regex(/^(\d{17,20})?$/, "A Discord user ID is 17 to 20 digits").optional().transform((v) => v || undefined);
const PUSH_HOSTS = ["fcm.googleapis.com", "updates.push.services.mozilla.com", ".push.services.mozilla.com", ".push.apple.com", ".notify.windows.com"];

export const channelConfig = {
  email: z.object({ email: z.email().max(254).transform((e) => e.toLowerCase()) }),
  sms: z.object({ phone: z.string().transform((s) => s.replace(/[\s()-]/g, "")).pipe(z.string().regex(/^\+[1-9]\d{7,14}$/, "Use the international format, for example +44 7700 900123")) }),
  discord: z.object({ url: z.string().refine((u) => hostIn(["discord.com", "discordapp.com", "ptb.discord.com", "canary.discord.com"])(u) && new URL(u).pathname.startsWith("/api/webhooks/"), "Paste the full Discord webhook URL (https://discord.com/api/webhooks/…)"), mentionId: discordUserId }),
  slack: z.object({ url: z.string().refine(hostIn(["hooks.slack.com"]), "Paste the full Slack webhook URL (https://hooks.slack.com/…)") }),
  telegram: z.object({ botToken: z.string().regex(/^\d+:[\w-]{30,}$/, "That doesn't look like a bot token from @BotFather"), chatId: z.string().regex(/^(-?\d+|@\w{4,})$/, "Use a numeric chat ID or @channelname") }),
  webhook: z.object({
    url: z.url({ protocol: /^https?$/ }).refine((u) => { try { const x = new URL(u); assertHostAllowed(x.hostname, Number(x.port) || (x.protocol === "https:" ? 443 : 80)); return true; } catch { return false; } }, "That address can't be used"),
    secret: z.string().min(16),
  }),
  push: z.object({ endpoint: z.string().refine(hostIn(PUSH_HOSTS), "Unknown push service"), keys: z.object({ p256dh: z.string().min(20), auth: z.string().min(8) }) }),
} as const;
export type ChannelType = keyof typeof channelConfig;
type Cfg<T extends ChannelType> = z.infer<(typeof channelConfig)[T]>;

export function channelLabel(type: ChannelType, cfg: unknown): string {
  const c = cfg as Record<string, string>;
  switch (type) {
    case "email": return c.email;
    case "sms": return `${c.phone.slice(0, 3)} •••• ${c.phone.slice(-4)}`;
    case "telegram": return `Chat ${c.chatId}`;
    case "webhook": return new URL(c.url).host;
    case "push": return "This browser";
    default: return `Webhook …${c.url.slice(-4)}`;
  }
}

/** Shared HTTP error policy: 4xx is permanent except 408/425/429; 5xx and network errors are retried. */
async function post(url: string, body: string, headers: Record<string, string>, guarded: boolean, what: string): Promise<{ text: string; status: number }> {
  let status: number, text: string, retryAfter: string | undefined;
  try {
    if (guarded) {
      const r = await safeRequest(url, { method: "POST", body, headers, timeoutMs: 15_000, maxBodyBytes: 20_000 });
      ({ status } = r); text = r.body; retryAfter = r.headers["retry-after"];
    } else {
      const r = await fetch(url, { method: "POST", body, headers, signal: AbortSignal.timeout(15_000), redirect: "error" });
      status = r.status; text = await r.text(); retryAfter = r.headers.get("retry-after") ?? undefined;
    }
  } catch (e) {
    throw new SendError(`Couldn't reach ${what}: ${(e as Error).message}`, (e as { code?: string }).code === "BLOCKED_TARGET");
  }
  if (status >= 200 && status < 300) return { text, status };
  let detail = text.slice(0, 200);
  try { const j = JSON.parse(text); detail = String(j.message ?? j.description ?? j.error ?? detail).slice(0, 200); } catch {}
  throw new SendError(`${what} rejected the message (HTTP ${status})${detail ? `: ${detail}` : ""}`, status < 500 && ![408, 425, 429].includes(status), Math.min(Number(retryAfter) || 0, 3600) || undefined);
}

export async function sendEmail(to: string, m: { subject: string; html: string; text: string }, idempotencyKey?: string): Promise<string> {
  const e = env();
  if (!emailConfigured()) throw new SendError("Email isn't set up on this server (EMAIL_FROM plus RESEND_API_KEY or SMTP_URL)", true);
  if (e.RESEND_API_KEY) {
    const r = await post(`${e.RESEND_API_BASE}/emails`, JSON.stringify({ from: e.EMAIL_FROM, to: [to], ...m }),
      { authorization: `Bearer ${e.RESEND_API_KEY}`, "content-type": "application/json", ...(idempotencyKey ? { "idempotency-key": idempotencyKey } : {}) }, false, "Resend");
    return String(JSON.parse(r.text).id);
  }
  // Nodemailer waits two minutes by default, which looks like a frozen page.
  const t = nodemailer.createTransport({ url: e.SMTP_URL!, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 20_000 });
  try {
    const info = await t.sendMail({ from: e.EMAIL_FROM, to, ...m, messageId: idempotencyKey && `<${idempotencyKey}@uptime-monitor>` });
    if (!info.accepted.length) throw new SendError("The mail server didn't accept the recipient", true);
    return info.messageId;
  } catch (err) {
    if (err instanceof SendError) throw err;
    const x = err as Error & { responseCode?: number; code?: string };
    if (x.code === "ETIMEDOUT" || x.code === "ECONNECTION") throw new SendError("Couldn't reach the mail server. Some hosts block email ports (Render's free plan does). Use RESEND_API_KEY instead, which doesn't need them.");
    throw new SendError(`Mail server error: ${x.message.slice(0, 200)}`, x.code === "EAUTH" || (x.responseCode ?? 0) >= 500);
  } finally { t.close(); }
}

export async function sendSms(to: string, body: string): Promise<string> {
  const e = env();
  if (!smsConfigured()) throw new SendError("SMS isn't set up on this server (TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, TWILIO_FROM)", true);
  const allowed = e.SMS_ALLOWED_PREFIXES.split(",").map((s) => s.trim()).filter(Boolean);
  if (allowed.length && !allowed.some((p) => to.startsWith(p))) throw new SendError("SMS to that country isn't enabled on this server", true);
  if (await rateLimit("sms:all", e.SMS_DAILY_LIMIT_TOTAL, 86_400)) throw new SendError("This server's daily SMS limit is reached", true);
  const form = new URLSearchParams({ To: to, Body: body, [e.TWILIO_FROM!.startsWith("MG") ? "MessagingServiceSid" : "From"]: e.TWILIO_FROM! });
  if (e.APP_URL.startsWith("https:")) form.set("StatusCallback", `${e.APP_URL}/api/v1/hooks/twilio`);
  const r = await post(`${e.TWILIO_API_BASE}/2010-04-01/Accounts/${e.TWILIO_ACCOUNT_SID}/Messages.json`, form.toString(), {
    authorization: "Basic " + Buffer.from(`${e.TWILIO_ACCOUNT_SID}:${e.TWILIO_AUTH_TOKEN}`).toString("base64"), "content-type": "application/x-www-form-urlencoded",
  }, false, "Twilio");
  const j = JSON.parse(r.text);
  if (["failed", "undelivered"].includes(j.status)) throw new SendError(`Twilio couldn't send it: ${j.error_message ?? j.status}`, true);
  return j.sid;
}

const json = { "content-type": "application/json" };

export async function sendToChannel(ch: Pick<Channel, "type" | "configEnc">, p: AlertPayload, deliveryId: string, tz: string): Promise<string | null> {
  const cfg = decryptJson<unknown>(ch.configEnc);
  const url = links(p).incident ?? links(p).monitor;
  switch (ch.type) {
    case "email": return sendEmail((cfg as Cfg<"email">).email, alertEmail(p, tz), deliveryId);
    case "sms": return sendSms((cfg as Cfg<"sms">).phone, smsText(p));
    case "discord": {
      const { url: hook, mentionId } = cfg as Cfg<"discord">;
      const r = await post(hook + "?wait=true", JSON.stringify({
        content: mentionId && `<@${mentionId}>`,
        // Discord downloads the picture itself, so it has to be at a public address.
        username: BRAND, avatar_url: env().APP_URL.startsWith("https:") ? `${env().APP_URL}/avatar.png` : undefined, allowed_mentions: { parse: [], users: mentionId ? [mentionId] : [] },
        embeds: [{ title: subject(p).slice(0, 250), url, description: lead(p), color: colourInt(p.kind), timestamp: p.at, fields: facts(p, tz).slice(0, 25).map(([name, value]) => ({ name, value: value.slice(0, 1000), inline: value.length < 30 })) }],
      }), json, true, "Discord");
      return JSON.parse(r.text || "{}").id ?? null;
    }
    case "slack": {
      const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
      await post((cfg as Cfg<"slack">).url, JSON.stringify({
        text: esc(subject(p)), attachments: [{ color: "#" + colourInt(p.kind).toString(16).padStart(6, "0"), blocks: [
          { type: "section", text: { type: "mrkdwn", text: `*<${url}|${esc(subject(p))}>*\n${esc(lead(p))}` } },
          { type: "section", fields: facts(p, tz).slice(0, 10).map(([k, v]) => ({ type: "mrkdwn", text: `*${k}*\n${esc(v).slice(0, 1900)}` })) },
        ] }],
      }), json, true, "Slack");
      return null;
    }
    case "telegram": {
      const c = cfg as Cfg<"telegram">;
      try {
        const r = await post(`https://api.telegram.org/bot${c.botToken}/sendMessage`, JSON.stringify({
          chat_id: c.chatId, text: [subject(p), "", lead(p), "", ...facts(p, tz).map(([k, v]) => `${k}: ${v}`), "", url].join("\n"), link_preview_options: { is_disabled: true },
        }), json, true, "Telegram");
        return String(JSON.parse(r.text).result?.message_id ?? "");
      } catch (e) { // never let the bot token reach a log or the database
        if (e instanceof SendError) e.message = e.message.replaceAll(c.botToken, "•••");
        throw e;
      }
    }
    case "webhook": {
      const c = cfg as Cfg<"webhook">;
      const body = JSON.stringify({ id: deliveryId, event: `monitor.${p.kind}`, data: p, url });
      const t = Math.floor(Date.now() / 1000);
      const signature = createHmac("sha256", c.secret).update(`${t}.${body}`).digest("hex");
      await post(c.url, body, { ...json, "x-uptime-id": deliveryId, "x-uptime-signature": `t=${t},v1=${signature}` }, true, "Your webhook");
      return null;
    }
    case "push": {
      if (!pushConfigured()) throw new SendError("Browser push isn't set up on this server (VAPID keys)", true);
      const e = env();
      const d = webpush.generateRequestDetails(cfg as Cfg<"push">, JSON.stringify({ title: subject(p), body: lead(p), url, tag: p.incidentId ?? deliveryId }), {
        vapidDetails: { subject: e.APP_URL.startsWith("https:") ? e.APP_URL : "mailto:admin@example.com", publicKey: e.VAPID_PUBLIC_KEY!, privateKey: e.VAPID_PRIVATE_KEY! }, TTL: 86_400, urgency: "high",
      });
      const headers = Object.fromEntries(Object.entries(d.headers).map(([k, v]) => [k.toLowerCase(), String(v)]));
      await postBinary(d.endpoint, d.body as Buffer, headers);
      return null;
    }
  }
}

async function postBinary(url: string, body: Buffer, headers: Record<string, string>) {
  // The endpoint host was checked against the known push services when it was saved.
  let r: Response;
  try { r = await fetch(url, { method: "POST", body: new Uint8Array(body), headers, redirect: "error", signal: AbortSignal.timeout(15_000) }); }
  catch (e) { throw new SendError(`Couldn't reach the push service: ${(e as Error).message}`); }
  if (r.ok) return;
  if (r.status === 404 || r.status === 410) throw new SendError("This browser's push subscription has expired. Turn push on again from that browser.", true);
  throw new SendError(`Push service rejected the message (HTTP ${r.status})`, r.status < 500 && r.status !== 429);
}
