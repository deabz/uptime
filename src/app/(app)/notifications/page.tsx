"use client";
import { Bell, Hash, Mail, MessageSquare, Send, Smartphone, Webhook } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { DeliveryRow } from "@/components/dashboard";
import { Button, Confirm, cx, Dialog, Empty, Field, Input, Loading, PageHead, Panel, Switch, Toggle, useNow } from "@/components/ui";
import { act, call, reload, useApi, type ApiError } from "@/lib/api";
import type { Account, ChannelView, DeliveryView } from "@/lib/types";

const TYPES = {
  email: { name: "Email", icon: Mail, about: "Full details, with a link to the incident.", fields: [["email", "Email address", "you@example.com", "We'll send a 6-digit code to confirm it."]] },
  sms: { name: "SMS", icon: Smartphone, about: "A short text to any mobile.", fields: [["phone", "Mobile number", "+44 7700 900123", "Include the country code. We'll text a 6-digit code to confirm it."]] },
  discord: { name: "Discord", icon: MessageSquare, about: "A message in a server channel.", fields: [["url", "Webhook URL", "https://discord.com/api/webhooks/…", "In Discord: Edit channel, Integrations, Webhooks, New webhook, Copy webhook URL."], ["mentionId", "User ID to mention (optional)", "123456789012345678", "In Discord: Settings, Advanced, turn on Developer Mode. Then right-click your name and choose Copy User ID."]] },
  telegram: { name: "Telegram", icon: Send, about: "A message from your own bot.", fields: [["botToken", "Bot token", "123456:ABC…", "Create a bot with @BotFather and paste the token it gives you."], ["chatId", "Chat ID", "123456789", "Message your bot first. @userinfobot will tell you your ID."]] },
  slack: { name: "Slack", icon: Hash, about: "A message in a workspace channel.", fields: [["url", "Webhook URL", "https://hooks.slack.com/services/…", "In Slack: create an app, turn on Incoming Webhooks, and add one to a channel."]] },
  push: { name: "This browser", icon: Bell, about: "A notification on this device, even with the tab closed.", fields: [] },
  webhook: { name: "Webhook", icon: Webhook, about: "Signed JSON to your own address.", fields: [["url", "Address", "https://example.com/hooks/uptime", "We send a signed POST. The signing secret appears once you've added it."]] },
} as const;
type Type = keyof typeof TYPES;

const key = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "=")), (c) => c.charCodeAt(0));
async function subscribe(vapid: string) {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) throw new Error("This browser doesn't support notifications. On iPhone, add the site to your Home Screen first.");
  if ((await Notification.requestPermission()) !== "granted") throw new Error("Notifications are blocked for this site in your browser's settings");
  const reg = await navigator.serviceWorker.register("/sw.js");
  await navigator.serviceWorker.ready;
  const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key(vapid) }));
  const j = sub.toJSON();
  return { endpoint: j.endpoint, keys: j.keys };
}

export default function Notifications() {
  const { data: account } = useApi<Account>("/account");
  const { data: list } = useApi<ChannelView[]>("/channels");
  const { data: sent } = useApi<DeliveryView[]>("/deliveries?limit=50", 10_000);
  const [adding, setAdding] = useState<Type | null>(null), [verify, setVerify] = useState<ChannelView | null>(null), [removing, setRemoving] = useState<ChannelView | null>(null);
  const now = useNow(5000) ?? 0;
  const off = (t: Type) => (account && ((t === "email" && !account.server.email) || (t === "sms" && !account.server.sms) || (t === "push" && !account.server.push)) ? "Needs setting up on the server first" : null);
  return (
    <>
      <PageHead title="Notifications" sub="Each channel below gets one message when a site goes down and one when it's back." />
      {!list ? <Loading /> : <div className="grid gap-3">{list.map((c) => <ChannelCard key={c.id} c={c} onVerify={() => setVerify(c)} onRemove={() => setRemoving(c)} />)}{!list.length && <Panel><Empty title="No channels yet">Add at least one below, or nobody will hear about an outage.</Empty></Panel>}</div>}

      <h2 className="title mt-10 mb-4 text-xl">Add a channel</h2>
      <div className="grid grid-cols-2 gap-px overflow-hidden rounded-2xl border border-line bg-line lg:grid-cols-4">{(Object.keys(TYPES) as Type[]).map((t) => { const { name, icon: Icon, about } = TYPES[t], why = off(t); return <button key={t} type="button" disabled={!!why} onClick={() => setAdding(t)} className="flex flex-col items-start bg-coal p-4 text-left transition-colors sm:p-5 last:col-span-2 enabled:hover:bg-lift disabled:text-faint"><Icon className={cx("mb-4 size-5 shrink-0", why ? "text-faint" : "text-violet")} aria-hidden /><div className="font-semibold">{name}</div><div className="mt-1 text-sm text-faint">{why ?? about}</div></button>; })}</div>

      <Panel title="Alert log" className="mt-10">{!sent ? <Loading rows={2} h="h-10" /> : sent.length ? <ul className="divide-y divide-line text-sm">{sent.map((d) => <DeliveryRow key={d.id} d={d} now={now} retry />)}</ul> : <Empty title="Nothing sent yet">Every alert is listed here with the provider&rsquo;s answer. Use Send test on a channel to try it.</Empty>}</Panel>

      <AddDialog type={adding} vapid={account?.server.vapidPublicKey ?? null} onClose={() => setAdding(null)} onAdded={(c) => { setAdding(null); if (!c.verified) setVerify(c); }} />
      <VerifyDialog c={verify} onClose={() => setVerify(null)} />
      <Confirm open={!!removing} onClose={() => setRemoving(null)} title={`Remove ${removing?.name}?`} action="Remove channel" onConfirm={() => act(() => call("DELETE", `/channels/${removing!.id}`), "Channel removed", "/channels", "/deliveries")}>Alerts will stop going to {removing?.label}, and its log entries are deleted.</Confirm>
    </>
  );
}

function ChannelCard({ c, onVerify, onRemove }: { c: ChannelView; onVerify: () => void; onRemove: () => void }) {
  const t = TYPES[c.type as Type], Icon = t.icon;
  const [testing, setTesting] = useState(false), [secret, setSecret] = useState(false);
  const patch = (b: object) => act(() => call("PATCH", `/channels/${c.id}`, b), "Saved", "/channels");
  return (
    <section className="min-w-0 rounded-2xl border border-line bg-coal p-5"><div className="flex flex-wrap items-center gap-4">
      <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-white/[.06]"><Icon className={cx("size-5", c.enabled && c.verified ? "text-violet" : "text-faint")} aria-hidden /></span>
      <div className="min-w-0 flex-1 basis-48"><h2 className="font-semibold">{c.name}</h2><div className="truncate text-sm text-faint">{t.name === c.name ? c.label : `${t.name}, ${c.label}`}</div></div>
      {c.verified ? <><Button size="sm" busy={testing} onClick={async () => { setTesting(true); await act(() => call("POST", `/channels/${c.id}/test`), "Test accepted. Check that it arrived."); await reload("/deliveries"); setTesting(false); }}>Send test</Button><Button size="sm" look="ghost" onClick={onRemove}>Remove</Button><Switch label={`${c.name} on`} checked={c.enabled} onChange={(enabled) => patch({ enabled })} /></> : <><span className="text-sm text-slow">Not confirmed</span><Button size="sm" look="primary" onClick={onVerify}>Enter code</Button><Button size="sm" look="ghost" onClick={onRemove}>Remove</Button></>}</div>
      {c.verified && <div className={cx("mt-4 grid gap-x-10 border-t border-line pt-2 sm:grid-cols-3", !c.enabled && "opacity-45")}><Toggle label="Goes down" disabled={!c.enabled} checked={c.onDown} onChange={(onDown) => patch({ onDown })} /><Toggle label="Comes back" disabled={!c.enabled} checked={c.onRecovery} onChange={(onRecovery) => patch({ onRecovery })} /><Toggle label="Certificate expiring" disabled={!c.enabled} checked={c.onSsl} onChange={(onSsl) => patch({ onSsl })} /></div>}
      {c.type === "discord" && (
        <form key={c.mentionId} className="mt-3 flex flex-wrap items-end gap-2 border-t border-line pt-4" onSubmit={(e) => { e.preventDefault(); patch({ mentionId: String(new FormData(e.currentTarget).get("mentionId")) }); }}>
          <Field label="Mention in every alert" hint="A Discord user ID. Leave empty for no mention." className="w-full max-w-xs">{(p) => <Input {...p} name="mentionId" defaultValue={c.mentionId} placeholder="No one" inputMode="numeric" pattern="\d{17,20}" title="17 to 20 digits" />}</Field>
          <Button type="submit" className="sm:mb-[26px]">Save</Button>
        </form>)}
      {c.secret && <div className="mt-3 text-sm text-dim">Signing secret: {secret ? <code className="break-all text-ink">{c.secret}</code> : <button type="button" className="font-semibold text-ink underline underline-offset-4" onClick={() => setSecret(true)}>Show</button>}</div>}
    </section>
  );
}

function AddDialog({ type, vapid, onClose, onAdded }: { type: Type | null; vapid: string | null; onClose: () => void; onAdded: (c: ChannelView) => void }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState<ApiError | null>(null);
  const close = () => { setError(null); onClose(); };
  const t = type && TYPES[type];
  return (
    <Dialog open={!!type} onClose={close} title={`Add ${t?.name === "This browser" ? "this browser" : t?.name ?? ""}`}>{t && (
      <form className="grid gap-4" onSubmit={async (e) => {
        e.preventDefault(); setBusy(true); setError(null);
        const { name, ...config } = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
        try {
          const c = await call<ChannelView & { codeError?: string }>("POST", "/channels", { type, name, config: type === "push" ? await subscribe(vapid!) : config });
          await reload("/channels");
          if (c.codeError) toast.error(`The code wasn't sent: ${c.codeError}`); else toast.success(c.verified ? "Channel added. Send a test to check it." : "Code sent");
          onAdded(c);
        } catch (x) { setError(x as ApiError); }
        setBusy(false);
      }}>
        {t.fields.map(([k, label, ph, hint], i) => <Field key={k} label={label} hint={hint} error={error?.field === k ? error.message : null}>{(p) => <Input {...p} name={k} placeholder={ph} required={k !== "mentionId"} autoFocus={i === 0} type={k === "email" ? "email" : k === "phone" ? "tel" : "text"} autoComplete={k === "email" ? "email" : k === "phone" ? "tel" : "off"} spellCheck={false} />}</Field>)}
        <Field label="Name" hint="So you can tell your channels apart.">{(p) => <Input {...p} name="name" defaultValue={t.name} required maxLength={60} />}</Field>
        {error && !t.fields.some(([k]) => k === error.field) && <p role="alert" className="text-sm text-down">{error.message}</p>}
        <Button type="submit" look="primary" busy={busy}>{type === "email" || type === "sms" ? "Send code" : type === "push" ? "Allow notifications" : "Add channel"}</Button>
      </form>)}</Dialog>
  );
}
function VerifyDialog({ c, onClose }: { c: ChannelView | null; onClose: () => void }) {
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  return (
    <Dialog open={!!c} onClose={() => { setError(null); onClose(); }} title="Enter the code">{c && <form className="grid gap-4" onSubmit={async (e) => {
      e.preventDefault(); setBusy(true); setError(null);
      try { await call("POST", `/channels/${c.id}/verify`, { code: new FormData(e.currentTarget).get("code") }); toast.success("Confirmed. Alerts are on."); await reload("/channels"); onClose(); } catch (x) { setError((x as Error).message); }
      setBusy(false);
    }}><Field label="6-digit code" hint={`Sent to ${c.label}. It works for 15 minutes.`} error={error}>{(p) => <Input {...p} name="code" inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required autoFocus className="num !h-14 text-center !text-2xl tracking-[.4em]" />}</Field><Button type="submit" look="primary" busy={busy}>Confirm</Button><Button look="ghost" onClick={() => act(() => call("POST", `/channels/${c.id}/code`), "New code sent")}>Send a new code</Button></form>}</Dialog>
  );
}
