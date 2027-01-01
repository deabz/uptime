import { and, desc, eq, gt, ilike, isNull, lt, or, sql } from "drizzle-orm";
import { createHmac, randomUUID } from "node:crypto";
import { Hono } from "hono";
import { z } from "zod";
import { BRAND } from "../../lib/brand";
import { decryptJson, encryptJson, hashCode, randomToken, safeEqual, sixDigitCode } from "../crypto";
import { db, transaction } from "../db";
import {
  channels, deliveries, incidentEvents, incidents, maintenanceMonitors, maintenanceWindows, monitors, statusPageMonitors, statusPages, users, type Channel,
} from "../db/schema";
import { emailConfigured, env } from "../env";
import { analytics } from "../insights";
import { deliver } from "../notify/dispatch";
import { channelConfig, channelLabel, discordUserId, sendEmail, sendSms, type ChannelType } from "../notify/providers";
import { accountEmail } from "../notify/templates";
import { RANGES, type Range } from "../stats";
import { body, csv, csvResponse, fail, limit, notFound, ownMonitors, parse, requireUser, sessionOnly, uuid, type AppEnv, type Ctx } from "./core";

/* ------------------------------------------------------------- incidents */

const incidentSelect = () => db().select({ incident: incidents, name: monitors.name, target: monitors.target }).from(incidents).innerJoin(monitors, eq(monitors.id, incidents.monitorId));
const flat = (r: { incident: typeof incidents.$inferSelect; name: string; target: string }) => ({ ...r.incident, monitorName: r.name, target: r.target });

export const incidentRoutes = new Hono<AppEnv>()
  .use(requireUser)
  .get("/", async (c) => {
    const state = c.req.query("state"), before = c.req.query("before"), search = c.req.query("q")?.slice(0, 100);
    const at = before && !isNaN(+new Date(before)) ? new Date(before) : null;
    const list = await incidentSelect().where(and(eq(incidents.userId, c.get("user").id),
      state === "active" ? isNull(incidents.resolvedAt) : state === "resolved" ? sql`${incidents.resolvedAt} is not null` : undefined,
      at ? lt(incidents.startedAt, at) : undefined, search ? ilike(monitors.name, `%${search.replace(/[%_\\]/g, "\\$&")}%`) : undefined)).orderBy(desc(incidents.startedAt)).limit(50);
    return c.json({ incidents: list.map(flat), next: list.length === 50 ? list[49].incident.startedAt : null });
  })
  .get("/export.csv", async (c) => {
    const list = await incidentSelect().where(eq(incidents.userId, c.get("user").id)).orderBy(desc(incidents.startedAt)).limit(20_000);
    return csvResponse(c, "incidents", csv(list.map(flat).map((i) => ({ ...i, downtimeSeconds: i.resolvedAt ? Math.round((+i.resolvedAt - +i.startedAt) / 1000) : "" })),
      ["monitorName", "target", "startedAt", "resolvedAt", "downtimeSeconds", "reason", "httpStatus", "errorCode", "description", "resolution"]));
  })
  .get("/:id", async (c) => {
    const [r] = await incidentSelect().where(and(eq(incidents.id, uuid(c)), eq(incidents.userId, c.get("user").id)));
    if (!r) throw notFound("Incident");
    const [events, sent] = await Promise.all([
      db().select().from(incidentEvents).where(eq(incidentEvents.incidentId, r.incident.id)).orderBy(incidentEvents.at, incidentEvents.id),
      db().select(deliveryView).from(deliveries).where(eq(deliveries.incidentId, r.incident.id)).orderBy(desc(deliveries.createdAt)),
    ]);
    return c.json({ ...flat(r), events, deliveries: sent });
  })
  .patch("/:id", async (c) => {
    const text = z.string().trim().max(5000).nullable();
    const b = await body(c, z.object({ description: text, resolution: text }).partial());
    if (!Object.keys(b).length) throw fail(422, "Nothing to change");
    const [r] = await db().update(incidents).set(b).where(and(eq(incidents.id, uuid(c)), eq(incidents.userId, c.get("user").id))).returning();
    if (!r) throw notFound("Incident");
    return c.json(r);
  })
  .post("/:id/notes", async (c) => {
    const b = await body(c, z.object({ message: z.string().trim().min(1, "Write something first").max(5000) }));
    const [i] = await db().select({ id: incidents.id }).from(incidents).where(and(eq(incidents.id, uuid(c)), eq(incidents.userId, c.get("user").id)));
    if (!i) throw notFound("Incident");
    const [e] = await db().insert(incidentEvents).values({ incidentId: i.id, kind: "note", message: b.message }).returning();
    return c.json(e, 201);
  });

/* -------------------------------------------------------------- channels */

const channelView = ({ configEnc, codeHash, codeExpiresAt, codeAttempts, userId, ...ch }: Channel) => ({
  ...ch, verified: !!ch.verifiedAt, ...(ch.type === "webhook" ? { secret: decryptJson<{ secret: string }>(configEnc).secret } : {}),
  ...(ch.type === "discord" ? { mentionId: decryptJson<{ mentionId?: string }>(configEnc).mentionId ?? "" } : {}),
});
const deliveryView = {
  id: deliveries.id, kind: deliveries.kind, channelId: deliveries.channelId, channelType: deliveries.channelType, channelLabel: deliveries.channelLabel, status: deliveries.status, attempts: deliveries.attempts,
  lastError: deliveries.lastError, createdAt: deliveries.createdAt, sentAt: deliveries.sentAt, nextAttemptAt: deliveries.nextAttemptAt, incidentId: deliveries.incidentId, monitorId: deliveries.monitorId,
  monitorName: sql<string>`${deliveries.payload}->>'monitorName'`,
};

async function sendCode(ch: Channel) {
  const code = sixDigitCode();
  const cfg = decryptJson<{ email?: string; phone?: string }>(ch.configEnc);
  await db().update(channels).set({ codeHash: hashCode(code, ch.id), codeExpiresAt: new Date(Date.now() + 15 * 60_000), codeAttempts: 0 }).where(eq(channels.id, ch.id));
  if (ch.type === "email") await sendEmail(cfg.email!, accountEmail({ subject: `${code} is your ${BRAND} code`, heading: "Confirm this address", lead: "Enter this code to start receiving alerts here. It works for 15 minutes.", code }));
  else await sendSms(cfg.phone!, `${code} is your ${BRAND} verification code. It expires in 15 minutes.`);
}

const own = async (userId: string, id: string) => {
  const [ch] = await db().select().from(channels).where(and(eq(channels.id, id), eq(channels.userId, userId)));
  if (!ch) throw notFound("Channel");
  return ch;
};
const codeLimits = async (c: Ctx, ch: { type: string }) => {
  const u = c.get("user"), userId = u.id;
  // Texts cost money, so they need more than a throwaway account.
  if (ch.type === "sms" && emailConfigured() && !u.emailVerifiedAt) throw fail(403, "Confirm your email before adding a phone number");
  await limit(c, `code:${userId}`, 5, 900);
  await limit(c, `code-day:${userId}`, 20, 86_400); // also caps how many codes anyone can guess at
  if (ch.type === "sms") await limit(c, `sms:${userId}`, env().SMS_DAILY_LIMIT_PER_USER, 86_400);
};

export const channelRoutes = new Hono<AppEnv>()
  .use(requireUser, sessionOnly)
  .get("/", async (c) => c.json((await db().select().from(channels).where(eq(channels.userId, c.get("user").id)).orderBy(channels.createdAt)).map(channelView)))
  .post("/", async (c) => {
    const userId = c.get("user").id;
    const b = await body(c, z.object({ type: z.enum(Object.keys(channelConfig) as [ChannelType, ...ChannelType[]]), name: z.string().trim().min(1, "Name this channel").max(60), config: z.record(z.string(), z.unknown()) }));
    if ((await db().$count(channels, eq(channels.userId, userId))) >= 50) throw fail(422, "You can have up to 50 channels");
    const cfg = parse(channelConfig[b.type], b.type === "webhook" ? { ...b.config, secret: randomToken(24) } : b.config);
    const needsCode = b.type === "email" || b.type === "sms";
    if (needsCode) await codeLimits(c, b);
    const [ch] = await db().insert(channels).values({
      userId, type: b.type, name: b.name, configEnc: encryptJson(cfg), label: channelLabel(b.type, cfg), verifiedAt: needsCode ? null : new Date(),
    }).returning();
    let codeError: string | undefined;
    if (needsCode) try { await sendCode(ch); } catch (e) { codeError = (e as Error).message; }
    return c.json({ ...channelView(ch), codeSent: needsCode && !codeError, codeError }, 201);
  })
  .patch("/:id", async (c) => {
    const ch = await own(c.get("user").id, uuid(c));
    const b = await body(c, z.object({ name: z.string().trim().min(1).max(60), enabled: z.boolean(), onDown: z.boolean(), onRecovery: z.boolean(), onSsl: z.boolean(), mentionId: discordUserId }).partial());
    if (!Object.keys(b).length) throw fail(422, "Nothing to change");
    const { mentionId, ...set } = b;
    if ("mentionId" in b) {
      if (ch.type !== "discord") throw fail(422, "Only Discord channels can mention someone");
      Object.assign(set, { configEnc: encryptJson({ ...decryptJson<object>(ch.configEnc), mentionId }) });
    }
    const [r] = await db().update(channels).set(set).where(eq(channels.id, ch.id)).returning();
    return c.json(channelView(r));
  })
  .delete("/:id", async (c) => { const ch = await own(c.get("user").id, uuid(c)); await db().delete(channels).where(eq(channels.id, ch.id)); return c.json({ ok: true }); })
  .post("/:id/code", async (c) => {
    const ch = await own(c.get("user").id, uuid(c));
    if (ch.verifiedAt) throw fail(409, "This channel is already verified");
    if (ch.type !== "email" && ch.type !== "sms") throw fail(409, "This channel doesn't need a code");
    await codeLimits(c, ch);
    try { await sendCode(ch); } catch (e) { throw fail(502, (e as Error).message); }
    return c.json({ ok: true });
  })
  .post("/:id/verify", async (c) => {
    const ch = await own(c.get("user").id, uuid(c));
    const b = await body(c, z.object({ code: z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit code") }));
    // Counting the attempt first, atomically, means parallel guesses can't beat the limit.
    const [t] = await db().update(channels).set({ codeAttempts: sql`${channels.codeAttempts} + 1` })
      .where(and(eq(channels.id, ch.id), lt(channels.codeAttempts, 5), gt(channels.codeExpiresAt, sql`now()`))).returning();
    if (!t?.codeHash) throw fail(400, "That code has expired. Send a new one.");
    if (!safeEqual(t.codeHash, hashCode(b.code, ch.id))) throw fail(400, "That code isn't right");
    const [r] = await db().update(channels).set({ verifiedAt: new Date(), codeHash: null, codeExpiresAt: null }).where(eq(channels.id, ch.id)).returning();
    // The code proves they own the inbox, so don't ask them to confirm the same address twice.
    const u = c.get("user");
    if (ch.type === "email" && !u.emailVerifiedAt && decryptJson<{ email: string }>(ch.configEnc).email === u.email)
      await db().update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, u.id));
    return c.json(channelView(r));
  })
  .post("/:id/test", async (c) => {
    const ch = await own(c.get("user").id, uuid(c));
    if (!ch.verifiedAt) throw fail(409, "Verify this channel first");
    await limit(c, `test:${ch.userId}`, 10, 300);
    const now = new Date();
    const [d] = await db().insert(deliveries).values({
      userId: ch.userId, channelId: ch.id, kind: "test", channelType: ch.type, channelLabel: ch.label, dedupeKey: `test:${randomUUID()}`, attempts: 1, leaseUntil: new Date(+now + 90_000),
      payload: { kind: "test", monitorName: "Test alert", target: env().APP_URL, at: now.toISOString() },
    }).returning();
    const r = await deliver(d); // sent now, so the answer on screen is the provider's own
    if (r.status === "failed") throw fail(502, r.lastError ?? "The test alert wasn't accepted");
    return c.json({ ok: true, status: r.status });
  });

export const deliveryRoutes = new Hono<AppEnv>()
  .use(requireUser)
  .get("/", async (c) => {
    const ch = z.uuid().safeParse(c.req.query("channel"));
    return c.json(await db().select(deliveryView).from(deliveries).where(and(eq(deliveries.userId, c.get("user").id), ch.success ? eq(deliveries.channelId, ch.data) : undefined))
      .orderBy(desc(deliveries.createdAt)).limit(Math.min(Number(c.req.query("limit")) || 50, 200)));
  })
  .post("/:id/retry", async (c) => {
    const [d] = await db().update(deliveries).set({ status: "pending", attempts: 0, nextAttemptAt: new Date(), leaseUntil: null })
      .where(and(eq(deliveries.id, uuid(c)), eq(deliveries.userId, c.get("user").id), eq(deliveries.status, "failed"), sql`${deliveries.channelId} is not null and ${deliveries.kind} <> 'test'`)).returning({ id: deliveries.id });
    if (!d) throw fail(409, "Only failed alerts can be sent again");
    return c.json({ ok: true });
  });

/* ----------------------------------------------------------- maintenance */

const windowBody = z.object({
  title: z.string().trim().min(1, "Give this window a title").max(120), description: z.string().trim().max(2000).nullish().transform((v) => v || null),
  startsAt: z.coerce.date(), endsAt: z.coerce.date(), monitorIds: z.array(z.uuid()).min(1, "Choose at least one monitor").max(500),
}).refine((w) => w.endsAt > w.startsAt, { path: ["endsAt"], message: "The end must be after the start" })
  .refine((w) => +w.endsAt - +w.startsAt <= 31 * 86_400_000, { path: ["endsAt"], message: "A window can last up to 31 days" })
  .refine((w) => +w.endsAt > Date.now(), { path: ["endsAt"], message: "The end must be in the future" });

export const maintenanceRoutes = new Hono<AppEnv>()
  .use(requireUser)
  .get("/", async (c) => {
    const list = await db().select({
      w: maintenanceWindows,
      monitorIds: sql<string[]>`coalesce((select array_agg(mm.monitor_id) from ${maintenanceMonitors} mm where mm.window_id = ${maintenanceWindows.id}), '{}')`,
    }).from(maintenanceWindows).where(eq(maintenanceWindows.userId, c.get("user").id)).orderBy(desc(maintenanceWindows.startsAt)).limit(200);
    return c.json(list.map(({ w, monitorIds }) => ({ ...w, monitorIds })));
  })
  .post("/", async (c) => {
    const { monitorIds, ...b } = await body(c, windowBody);
    const ids = await ownMonitors(c.get("user").id, monitorIds);
    const w = await transaction(async (tx) => {
      const [w] = await tx.insert(maintenanceWindows).values({ ...b, userId: c.get("user").id }).returning();
      await tx.insert(maintenanceMonitors).values(ids.map((monitorId) => ({ windowId: w.id, monitorId })));
      return w;
    });
    return c.json({ ...w, monitorIds: ids }, 201);
  })
  .put("/:id", async (c) => {
    const { monitorIds, ...b } = await body(c, windowBody);
    const id = uuid(c), ids = await ownMonitors(c.get("user").id, monitorIds);
    await transaction(async (tx) => {
      const r = await tx.update(maintenanceWindows).set(b).where(and(eq(maintenanceWindows.id, id), eq(maintenanceWindows.userId, c.get("user").id))).returning();
      if (!r.length) throw notFound("Maintenance window");
      await tx.delete(maintenanceMonitors).where(eq(maintenanceMonitors.windowId, id));
      await tx.insert(maintenanceMonitors).values(ids.map((monitorId) => ({ windowId: id, monitorId })));
    });
    return c.json({ ok: true });
  })
  /** Ends an active window now, or cancels one that hasn't started. */
  .delete("/:id", async (c) => {
    const mine = and(eq(maintenanceWindows.id, uuid(c)), eq(maintenanceWindows.userId, c.get("user").id));
    const ended = await db().update(maintenanceWindows).set({ endsAt: new Date() }).where(and(mine, lt(maintenanceWindows.startsAt, sql`now()`), gt(maintenanceWindows.endsAt, sql`now()`))).returning({ id: maintenanceWindows.id });
    if (ended.length) return c.json({ ok: true, ended: true }); // kept, so history still shows it
    const r = await db().delete(maintenanceWindows).where(mine).returning({ id: maintenanceWindows.id });
    if (!r.length) throw notFound("Maintenance window");
    return c.json({ ok: true, ended: false });
  });

/* ---------------------------------------------------------- status pages */

const httpsUrl = z.url({ protocol: /^https$/, message: "Use an https:// address" }).max(500).nullish().or(z.literal("")).transform((v) => v || null);
const pageBody = z.object({
  title: z.string().trim().min(1, "Give this page a title").max(100), description: z.string().trim().max(500).nullish().transform((v) => v || null),
  slug: z.string().trim().toLowerCase().regex(/^[a-z\d](?:[a-z\d-]{1,48}[a-z\d])$/, "Use 3–50 letters, numbers and hyphens"),
  accent: z.string().regex(/^#[\da-f]{6}$/i).default("#8b6cff"), logoUrl: httpsUrl, websiteUrl: httpsUrl, published: z.boolean().default(true),
  monitorIds: z.array(z.uuid()).max(200).default([]),
});
const taken = (e: unknown) => ((e as { cause?: { code?: string } }).cause?.code === "23505" ? fail(409, "That address is already taken") : e);

export const statusPageRoutes = new Hono<AppEnv>()
  .use(requireUser)
  .get("/", async (c) => {
    const list = await db().select({
      p: statusPages, monitorIds: sql<string[]>`coalesce((select array_agg(x.monitor_id order by x.position) from ${statusPageMonitors} x where x.page_id = ${statusPages.id}), '{}')`,
    }).from(statusPages).where(eq(statusPages.userId, c.get("user").id)).orderBy(statusPages.createdAt);
    return c.json(list.map(({ p, monitorIds }) => ({ ...p, monitorIds })));
  })
  .post("/", async (c) => {
    const { monitorIds, ...b } = await body(c, pageBody);
    const userId = c.get("user").id, ids = await ownMonitors(userId, monitorIds);
    if ((await db().$count(statusPages, eq(statusPages.userId, userId))) >= 20) throw fail(422, "You can have up to 20 status pages");
    try {
      return c.json(await transaction(async (tx) => {
        const [p] = await tx.insert(statusPages).values({ ...b, userId }).returning();
        if (ids.length) await tx.insert(statusPageMonitors).values(ids.map((monitorId, position) => ({ pageId: p.id, monitorId, position })));
        return { ...p, monitorIds: ids };
      }), 201);
    } catch (e) { throw taken(e); }
  })
  .put("/:id", async (c) => {
    const { monitorIds, ...b } = await body(c, pageBody);
    const id = uuid(c), userId = c.get("user").id, ids = await ownMonitors(userId, monitorIds);
    try {
      await transaction(async (tx) => {
        const r = await tx.update(statusPages).set(b).where(and(eq(statusPages.id, id), eq(statusPages.userId, userId))).returning();
        if (!r.length) throw notFound("Status page");
        await tx.delete(statusPageMonitors).where(eq(statusPageMonitors.pageId, id));
        if (ids.length) await tx.insert(statusPageMonitors).values(ids.map((monitorId, position) => ({ pageId: id, monitorId, position })));
      });
    } catch (e) { throw taken(e); }
    return c.json({ ok: true });
  })
  .delete("/:id", async (c) => {
    const r = await db().delete(statusPages).where(and(eq(statusPages.id, uuid(c)), eq(statusPages.userId, c.get("user").id))).returning({ id: statusPages.id });
    if (!r.length) throw notFound("Status page");
    return c.json({ ok: true });
  });

/* ------------------------------------------------- analytics and webhooks */

export const analyticsRoute = new Hono<AppEnv>().use(requireUser).get("/", async (c) => {
  const r = c.req.query("range") ?? "30d";
  return c.json(await analytics(c.get("user").id, r in RANGES ? (r as Range) : "30d"));
});

/** Delivery receipts from providers. Each request's signature is checked before anything is read. */
export const hookRoutes = new Hono()
  .post("/twilio", async (c) => {
    const e = env();
    if (!e.TWILIO_AUTH_TOKEN) throw notFound("Hook");
    const form = Object.fromEntries(new URLSearchParams(await c.req.text()));
    const signed = `${e.APP_URL}/api/v1/hooks/twilio` + Object.keys(form).sort().map((k) => k + form[k]).join("");
    if (!safeEqual(createHmac("sha1", e.TWILIO_AUTH_TOKEN).update(signed).digest("base64"), c.req.header("x-twilio-signature") ?? "")) throw fail(403, "Bad signature");
    await applyReceipt(form.MessageSid, form.MessageStatus === "delivered" ? "delivered" : ["failed", "undelivered"].includes(form.MessageStatus) ? "failed" : null, `The network couldn't deliver it (Twilio error ${form.ErrorCode || "unknown"})`);
    return c.body(null, 204);
  })
  .post("/resend", async (c) => {
    const secret = env().RESEND_WEBHOOK_SECRET;
    if (!secret) throw notFound("Hook");
    const raw = await c.req.text(), id = c.req.header("svix-id") ?? "", t = c.req.header("svix-timestamp") ?? "";
    const expected = createHmac("sha256", Buffer.from(secret.replace(/^whsec_/, ""), "base64")).update(`${id}.${t}.${raw}`).digest("base64");
    const good = (c.req.header("svix-signature") ?? "").split(" ").some((s) => s.startsWith("v1,") && safeEqual(s.slice(3), expected));
    if (!good || Math.abs(Date.now() / 1000 - Number(t)) > 300) throw fail(403, "Bad signature");
    const ev = JSON.parse(raw) as { type: string; data?: { email_id?: string; bounce?: { message?: string } } };
    await applyReceipt(ev.data?.email_id, ev.type === "email.delivered" ? "delivered" : ev.type === "email.bounced" ? "failed" : null, `Bounced: ${ev.data?.bounce?.message ?? "the address rejected it"}`);
    return c.body(null, 204);
  });

async function applyReceipt(providerId: string | undefined, status: "delivered" | "failed" | null, error: string) {
  if (!providerId || !status) return;
  await db().update(deliveries).set({ status, lastError: status === "failed" ? error.slice(0, 300) : null })
    .where(and(eq(deliveries.providerId, providerId), or(eq(deliveries.status, "sent"), eq(deliveries.status, "failed"))));
}
