"use client";
import { useState } from "react";
import { Button, cx, Dialog, Field, Input, Loading, PageHead, Panel, Select, useNow } from "@/components/ui";
import { act, call, useApi, type ApiError } from "@/lib/api";
import { ago, duration } from "@/lib/format";
import type { Account, SessionView, SystemView } from "@/lib/types";

export default function Settings() {
  const { data: a } = useApi<Account>("/account");
  const [del, setDel] = useState(false), [error, setError] = useState<ApiError | null>(null), [busy, setBusy] = useState("");
  const zones = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  if (!a) return <Loading />;
  const submit = (k: string, fn: (v: Record<string, string>) => Promise<unknown>, done: string) => async (e: React.FormEvent<HTMLFormElement>) => { e.preventDefault(); const form = e.currentTarget; setBusy(k); if (await act(() => fn(Object.fromEntries(new FormData(form)) as Record<string, string>), done, "/account") && k === "pw") form.reset(); setBusy(""); };
  return (
    <div><PageHead title="Settings" />
      <div className="grid items-start gap-4 lg:grid-cols-2"><div className="grid gap-4">
        <Panel title="Your details"><form className="grid gap-4" onSubmit={submit("me", (v) => call("PATCH", "/account", v), "Details saved")}><Field label="Name">{(p) => <Input {...p} name="name" defaultValue={a.name} required maxLength={80} />}</Field><Field label="Email" hint={a.emailVerified ? "Confirmed." : "Not confirmed yet."}>{(p) => <Input {...p} value={a.email} disabled className="opacity-60" />}</Field><Field label="Time zone" hint="Used for the times in your alerts.">{(p) => <Select {...p} name="timezone" defaultValue={a.timezone}>{!zones.includes(a.timezone) && <option>{a.timezone}</option>}{zones.map((z) => <option key={z}>{z}</option>)}</Select>}</Field><Button type="submit" className="justify-self-start" busy={busy === "me"}>Save details</Button></form></Panel>
        <Panel title="Password"><form className="grid gap-4" onSubmit={submit("pw", (v) => call("POST", "/account/password", v), "Password changed. Other devices are signed out.")}><Field label="Current password">{(p) => <Input {...p} name="current" type="password" autoComplete="current-password" required />}</Field><Field label="New password" hint="At least 10 characters. Changing it also removes your API keys.">{(p) => <Input {...p} name="password" type="password" autoComplete="new-password" minLength={10} required />}</Field><Button type="submit" className="justify-self-start" busy={busy === "pw"}>Change password</Button></form></Panel>
        </div><div className="grid gap-4"><Sessions /><System /><Panel title="Delete account"><p className="mb-4 text-sm text-dim">Deletes your monitors, history, channels and status pages straight away. This can&rsquo;t be undone.</p><Button look="danger" onClick={() => setDel(true)}>Delete account</Button></Panel></div>
      </div>
      <Dialog open={del} onClose={() => { setDel(false); setError(null); }} title="Delete your account?"><form className="grid gap-4" onSubmit={async (e) => { e.preventDefault(); setError(null); try { await call("DELETE", "/account", Object.fromEntries(new FormData(e.currentTarget))); location.href = "/"; } catch (x) { setError(x as ApiError); } }}><Field label="Enter your password to confirm" error={error?.message}>{(p) => <Input {...p} name="password" type="password" autoComplete="current-password" required autoFocus />}</Field><div className="flex justify-end gap-2"><Button onClick={() => setDel(false)}>Keep account</Button><Button type="submit" look="danger">Delete account</Button></div></form></Dialog>
    </div>
  );
}

/** "Chrome on Windows" from a user-agent string. Good enough to recognise your own devices. */
function device(ua: string | null) {
  if (!ua) return "Unknown device";
  const has = (s: string) => ua.includes(s);
  const browser = has("Edg/") ? "Edge" : has("OPR/") ? "Opera" : has("Firefox/") || has("FxiOS") ? "Firefox" : has("Chrome/") || has("CriOS") ? "Chrome" : has("Safari/") ? "Safari" : "A browser";
  const os = has("iPhone") ? "iPhone" : has("iPad") ? "iPad" : has("Android") ? "Android" : has("Windows") ? "Windows" : has("Mac OS") ? "Mac" : has("Linux") ? "Linux" : "an unknown device";
  return `${browser} on ${os}`;
}
function Sessions() {
  const { data } = useApi<SessionView[]>("/account/sessions");
  const now = useNow(30_000) ?? 0;
  return (
    <Panel title="Where you're logged in">{!data ? <Loading rows={2} h="h-10" /> : <><ul className="divide-y divide-line text-sm">{data.map((s, i) => <li key={i} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-3"><span className="font-medium">{device(s.userAgent)}</span>{s.ip && s.ip !== "direct" && <span className="text-faint">{s.ip}</span>}<span className={cx("ml-auto", s.current ? "font-semibold text-up" : "text-faint")}>{s.current ? "This device" : `Active ${ago(s.lastSeenAt, now)}`}</span></li>)}</ul>{data.length > 1 && <Button size="sm" className="mt-3" onClick={() => act(() => call("DELETE", "/account/sessions"), "Logged out everywhere else", "/account/sessions")}>Log out everywhere else</Button>}</>}</Panel>
  );
}
function System() {
  const { data: s } = useApi<SystemView>("/account/system", 15_000);
  const now = useNow(5000) ?? 0;
  if (!s) return <Panel title="System"><Loading rows={3} h="h-8" /></Panel>;
  const off = s.gaps.reduce((a, g) => a + (+new Date(g.endedAt) - +new Date(g.startedAt)) / 1000, 0);
  const rows: [string, string, "ok" | "bad" | "off"][] = [
    ["Checks", s.ok ? `Running, last seen ${ago(s.lastBeat, now)}` : s.workers ? `${s.overdueMonitors} overdue, ${s.stuckAlerts} alerts stuck` : "Not running", s.ok ? "ok" : "bad"],
    ["Time off in the last 7 days", off ? `${duration(off)}, over ${s.gaps.length} gap${s.gaps.length === 1 ? "" : "s"}` : "None", off ? "bad" : "ok"],
    ["Email", s.email ? `Through ${s.email}` : "Not set up", s.email ? "ok" : "off"], ["SMS", s.sms ? "Through Twilio" : "Not set up", s.sms ? "ok" : "off"], ["Browser notifications", s.push ? "Ready" : "Not set up", s.push ? "ok" : "off"],
    ["Outside watchdog", s.externalHeartbeat ? "Reporting every minute" : "Not set up", s.externalHeartbeat ? "ok" : "off"], ["Sign-ups", s.registrationOpen ? "Open to anyone" : "Closed", s.registrationOpen ? "off" : "ok"], ["Individual checks kept for", `${s.retentionDays} days`, "ok"], ["Version", s.version ?? "Unknown", "ok"],
  ];
  return <Panel title="System"><dl className="divide-y divide-line text-sm">{rows.map(([k, v, t]) => <div key={k} className="flex justify-between gap-4 py-2.5"><dt className="text-faint">{k}</dt><dd className={cx("text-right", t === "bad" ? "font-semibold text-down" : t === "off" && "text-dim")}>{v}</dd></div>)}</dl></Panel>;
}
