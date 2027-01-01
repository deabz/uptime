"use client";
import { motion, AnimatePresence } from "motion/react";
import { ChevronDown, Plus, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";
import { ApiError, call, reload, useApi } from "@/lib/api";
import { ms } from "@/lib/format";
import type { ChannelView, MonitorDetail } from "@/lib/types";
import { Button, cx, Field, Input, LinkButton, Panel, Select, Tabs, Textarea, Toggle } from "./ui";

type Result = { ok: boolean; responseMs: number | null; httpStatus?: number; errorMessage?: string; cert?: { validTo: string; issuer: string } };
type Header = { k: string; v: string; saved?: boolean };
type JsonRule = { path: string; op: string; value?: string };
const INTERVALS = [[60, "1 minute"], [120, "2 minutes"], [300, "5 minutes"], [600, "10 minutes"], [900, "15 minutes"], [1800, "30 minutes"], [3600, "1 hour"], [21600, "6 hours"], [86400, "1 day"]] as const;

export function MonitorForm({ monitor: m }: { monitor?: MonitorDetail }) {
  const router = useRouter();
  const { data: channels } = useApi<ChannelView[]>("/channels");
  const [f, setF] = useState({
    name: m?.name ?? "", type: m?.type ?? ("http" as "http" | "tcp" | "dns"), target: m?.target ?? "", groupName: m?.groupName ?? "", tags: m?.tags.join(", ") ?? "",
    intervalSeconds: m?.intervalSeconds ?? 300, timeout: (m?.timeoutMs ?? 10_000) / 1000, retryIntervalSeconds: m?.retryIntervalSeconds ?? 30, failureThreshold: m?.failureThreshold ?? 3, recoveryThreshold: m?.recoveryThreshold ?? 1,
    degraded: m ? (m.degradedMs === null ? "" : String(m.degradedMs)) : "3000", method: m?.method ?? "GET", body: m?.body ?? "", expectedStatus: m?.expectedStatus ?? "200-299", keyword: m?.keyword ?? "", keywordAbsent: m?.keywordAbsent ?? false,
    followRedirects: m?.followRedirects ?? true, verifyTls: m?.verifyTls ?? true, sslExpiryDays: m?.sslExpiryDays.join(", ") ?? "30, 14, 7, 1", dnsRecordType: m?.dnsRecordType ?? "A", dnsExpected: m?.dnsExpected ?? "", notifyAll: m?.notifyAll ?? true, channelIds: m?.channelIds ?? ([] as string[]),
  });
  const [headers, setHeaders] = useState<Header[]>(m?.headerNames.map((k) => ({ k, v: "", saved: true })) ?? []);
  const [rules, setRules] = useState<JsonRule[]>((m?.jsonAssertions as JsonRule[]) ?? []);
  const [more, setMore] = useState(!!m), [busy, setBusy] = useState<"save" | "test" | null>(null), [error, setError] = useState<ApiError | null>(null), [result, setResult] = useState<Result | null>(null);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => { setF((x) => ({ ...x, [k]: v })); setResult(null); };
  const err = (k: string) => (error?.field?.startsWith(k) ? error.message : undefined);
  const payload = () => ({
    ...f, tags: f.tags.split(",").map((t) => t.trim()).filter(Boolean), timeoutMs: Math.round(Number(f.timeout) * 1000), degradedMs: f.degraded ? Number(f.degraded) : null,
    sslExpiryDays: f.sslExpiryDays.split(",").map((s) => Number(s.trim())).filter(Boolean), headers: Object.fromEntries(headers.filter((h) => h.k.trim()).map((h) => [h.k.trim(), h.saved && !h.v ? null : h.v])), jsonAssertions: f.type === "http" ? rules : [],
  });
  const fail = (e: unknown) => { const x = e as ApiError; setError(x); if (x.field && !["name", "target"].includes(x.field)) setMore(true); toast.error(x.message); };
  const test = async () => { setBusy("test"); setError(null); setResult(null); try { setResult(await call<Result>("POST", "/monitors/test", { ...payload(), name: f.name || "Test", id: m?.id })); } catch (e) { fail(e); } setBusy(null); };
  const save = async (e: React.FormEvent) => {
    e.preventDefault(); setBusy("save"); setError(null);
    try { const r = await call<{ id: string }>(m ? "PATCH" : "POST", m ? `/monitors/${m.id}` : "/monitors", payload()); toast.success(m ? "Changes saved" : "Monitor added. First check is running."); await reload("/monitors"); router.push(`/monitors/${r.id}`); }
    catch (x) { fail(x); setBusy(null); }
  };
  const num = (k: "retryIntervalSeconds" | "failureThreshold" | "recoveryThreshold" | "timeout", label: string, min: number, max: number, hint?: string) => <Field label={label} hint={hint} error={err(k === "timeout" ? "timeoutMs" : k)}>{(p) => <Input {...p} type="number" min={min} max={max} value={f[k]} onChange={(e) => set(k, Number(e.target.value))} />}</Field>;
  return (
    <form onSubmit={save} className="grid max-w-3xl gap-4">
      <Panel>
        <div className="grid gap-5">
          {!m && <Tabs label="What to monitor" value={f.type} onChange={(v) => set("type", v)} options={[["http", "Website or API"], ["tcp", "Port"], ["dns", "DNS record"]]} />}
          <Field label={f.type === "http" ? "Address" : f.type === "tcp" ? "Host and port" : "Domain"} error={err("target")}>{(p) => <Input {...p} value={f.target} onChange={(e) => set("target", e.target.value)} placeholder={{ http: "https://example.com", tcp: "db.example.com:5432", dns: "example.com" }[f.type]} required autoFocus={!m} spellCheck={false} autoCapitalize="none" />}</Field>
          <div className="grid gap-5 sm:grid-cols-2">
            <Field label="Name" error={err("name")}>{(p) => <Input {...p} value={f.name} onChange={(e) => set("name", e.target.value)} placeholder="My website" required maxLength={100} />}</Field>
            <Field label="Check every" error={err("intervalSeconds")}>{(p) => <Select {...p} value={f.intervalSeconds} onChange={(e) => set("intervalSeconds", Number(e.target.value))}>{!INTERVALS.some(([v]) => v === f.intervalSeconds) && <option value={f.intervalSeconds}>{f.intervalSeconds} seconds</option>}{INTERVALS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}</Select>}</Field>
          </div>
          {f.type === "dns" && <div className="grid gap-5 sm:grid-cols-2"><Field label="Record type">{(p) => <Select {...p} value={f.dnsRecordType} onChange={(e) => set("dnsRecordType", e.target.value)}>{["A", "AAAA", "CNAME", "MX", "TXT", "NS"].map((t) => <option key={t}>{t}</option>)}</Select>}</Field><Field label="Expected value" hint="Leave empty to only check that the record exists.">{(p) => <Input {...p} value={f.dnsExpected} onChange={(e) => set("dnsExpected", e.target.value)} />}</Field></div>}
        </div>
      </Panel>

      <button type="button" aria-expanded={more} onClick={() => setMore(!more)} className="flex items-center gap-2 justify-self-start rounded-lg py-2 text-sm font-semibold text-dim hover:text-ink"><motion.span animate={{ rotate: more ? 180 : 0 }}><ChevronDown className="size-4" /></motion.span>Request, rules and alert settings</button>
      <AnimatePresence initial={false}>{more && <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1, transitionEnd: { overflow: "visible" } }} exit={{ height: 0, opacity: 0, overflow: "hidden" }} transition={{ duration: 0.25 }} className="grid gap-4 overflow-hidden">
        {f.type === "http" && <Panel title="Request"><div className="grid gap-5">
          <div className="grid gap-5 sm:grid-cols-2"><Field label="Method">{(p) => <Select {...p} value={f.method} onChange={(e) => set("method", e.target.value)}>{["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"].map((x) => <option key={x}>{x}</option>)}</Select>}</Field><Field label="Healthy status codes" hint="Codes or ranges, separated by commas." error={err("expectedStatus")}>{(p) => <Input {...p} value={f.expectedStatus} onChange={(e) => set("expectedStatus", e.target.value)} />}</Field></div>
          <div><div className="mb-1.5 text-sm font-medium">Headers</div><div className="grid gap-2">{headers.map((h, i) => { const up = (x: Partial<Header>) => setHeaders(headers.map((y, j) => (j === i ? { ...y, ...x } : y))); return <div key={i} className="flex gap-2"><Input aria-label="Header name" placeholder="Authorization" value={h.k} onChange={(e) => up({ k: e.target.value, saved: false })} /><Input aria-label="Header value" placeholder={h.saved ? "Saved. Type to replace." : "Value"} value={h.v} onChange={(e) => up({ v: e.target.value })} autoComplete="off" /><Button look="ghost" aria-label="Remove header" className="!px-2.5" onClick={() => setHeaders(headers.filter((_, j) => j !== i))}><Trash2 className="size-4" /></Button></div>; })}</div><Button size="sm" className="mt-2" onClick={() => setHeaders([...headers, { k: "", v: "" }])}><Plus className="size-3.5" />Add header</Button>{err("headers") && <p role="alert" className="mt-2 text-[13px] text-down">{err("headers")}</p>}<p className="mt-2 text-[13px] text-faint">Values are encrypted and never shown again after saving.</p></div>
          {!["GET", "HEAD"].includes(f.method) && <Field label="Body">{(p) => <Textarea {...p} value={f.body} onChange={(e) => set("body", e.target.value)} spellCheck={false} />}</Field>}
          <div className="divide-y divide-line"><Toggle label="Follow redirects" hint="Up to 5. Turn off to check the redirect itself." checked={f.followRedirects} onChange={(v) => set("followRedirects", v)} /><Toggle label="Require a valid certificate" hint="An expired or mismatched certificate counts as down." checked={f.verifyTls} onChange={(v) => set("verifyTls", v)} /></div>
        </div></Panel>}
        {f.type === "http" && <Panel title="What the response must contain"><div className="grid gap-5">
          <div className="grid gap-3 sm:grid-cols-[11rem_1fr]"><Field label="Text rule">{(p) => <Select {...p} value={f.keywordAbsent ? "absent" : "present"} onChange={(e) => set("keywordAbsent", e.target.value === "absent")}><option value="present">Must contain</option><option value="absent">Must not contain</option></Select>}</Field><Field label="Text" hint="Exact match, case-sensitive.">{(p) => <Input {...p} value={f.keyword} onChange={(e) => set("keyword", e.target.value)} placeholder="Welcome" />}</Field></div>
          <div><div className="mb-1.5 text-sm font-medium">JSON rules</div><div className="grid gap-2">{rules.map((r, i) => { const up = (x: Partial<JsonRule>) => setRules(rules.map((y, j) => (j === i ? { ...y, ...x } : y))); return <div key={i} className="flex flex-wrap gap-2 sm:flex-nowrap"><Input aria-label="JSON path" placeholder="data.status" value={r.path} onChange={(e) => up({ path: e.target.value })} /><Select aria-label="Condition" className="sm:!w-44" value={r.op} onChange={(e) => up({ op: e.target.value })}>{[["eq", "equals"], ["neq", "isn't"], ["exists", "exists"], ["contains", "contains"], ["gt", "is above"], ["lt", "is below"]].map(([v, t]) => <option key={v} value={v}>{t}</option>)}</Select>{r.op !== "exists" && <Input aria-label="Expected value" placeholder="ok" value={r.value ?? ""} onChange={(e) => up({ value: e.target.value })} />}<Button look="ghost" aria-label="Remove rule" className="!px-2.5" onClick={() => setRules(rules.filter((_, j) => j !== i))}><Trash2 className="size-4" /></Button></div>; })}</div><Button size="sm" className="mt-2" onClick={() => setRules([...rules, { path: "", op: "eq", value: "" }])}><Plus className="size-3.5" />Add JSON rule</Button>{err("jsonAssertions") && <p role="alert" className="mt-2 text-[13px] text-down">{err("jsonAssertions")}</p>}</div>
        </div></Panel>}
        <Panel title="When it counts as down"><div className="grid gap-5 sm:grid-cols-2">
          {num("failureThreshold", "Failed checks in a row", 1, 10, "1 alerts straight away. 3 rules out blips.")}{num("retryIntervalSeconds", "Seconds between retries", 10, 600)}{num("recoveryThreshold", "Good checks before it's back", 1, 10)}{num("timeout", "Time limit, in seconds", 1, 60)}
          <Field label="Mark as slow above" hint="Milliseconds. Leave empty to turn off." error={err("degradedMs")}>{(p) => <Input {...p} type="number" min={50} max={60000} value={f.degraded} onChange={(e) => set("degraded", e.target.value)} />}</Field>
          {f.type === "http" && <Field label="Certificate warnings" hint="Days before expiry, separated by commas." error={err("sslExpiryDays")}>{(p) => <Input {...p} value={f.sslExpiryDays} onChange={(e) => set("sslExpiryDays", e.target.value)} />}</Field>}
        </div></Panel>
        <Panel title="Organise and notify"><div className="grid gap-5">
          <div className="grid gap-5 sm:grid-cols-2"><Field label="Group">{(p) => <Input {...p} value={f.groupName} onChange={(e) => set("groupName", e.target.value)} placeholder="Shop" maxLength={60} />}</Field><Field label="Tags" hint="Separated by commas." error={err("tags")}>{(p) => <Input {...p} value={f.tags} onChange={(e) => set("tags", e.target.value)} placeholder="production, client" />}</Field></div>
          <Toggle label="Alert through every channel" hint="Turn off to choose channels for this monitor only." checked={f.notifyAll} onChange={(v) => set("notifyAll", v)} />
          {!f.notifyAll && <div className="grid min-w-0 gap-2 sm:grid-cols-2">{channels?.map((c) => { const on = f.channelIds.includes(c.id); return <label key={c.id} className={cx("flex min-w-0 cursor-pointer items-center gap-3 rounded-xl border p-3 text-sm", on ? "border-violet bg-violet/10" : "border-line-2")}><input type="checkbox" className="accent-violet" checked={on} onChange={() => set("channelIds", on ? f.channelIds.filter((x) => x !== c.id) : [...f.channelIds, c.id])} /><span className="min-w-0"><span className="block font-medium">{c.name}</span><span className="block truncate text-faint">{c.label}{!c.verified && ", not confirmed"}</span></span></label>; })}{!channels?.length && <p className="text-sm text-dim">You have no channels yet. Add one under Notifications.</p>}</div>}
        </div></Panel>
      </motion.div>}</AnimatePresence>

      <AnimatePresence>{result && <motion.div role="status" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className={cx("rounded-xl border px-4 py-3 text-sm", result.ok ? "border-up/35 bg-up/10" : "border-down/35 bg-down/10")}><span className="font-semibold">{result.ok ? "That works." : "That check failed."}</span> {result.ok ? [result.httpStatus && `HTTP ${result.httpStatus}`, `in ${ms(result.responseMs)}`, result.cert && `certificate valid until ${new Date(result.cert.validTo).toLocaleDateString("en-GB")}`].filter(Boolean).join(", ") + "." : `${result.errorMessage}.`}</motion.div>}</AnimatePresence>
      <div className="flex flex-wrap gap-2"><Button type="submit" look="primary" busy={busy === "save"}>{m ? "Save changes" : "Add monitor"}</Button><Button busy={busy === "test"} disabled={!f.target} onClick={test}>Try it now</Button><LinkButton look="ghost" href={m ? `/monitors/${m.id}` : "/dashboard"}>Cancel</LinkButton></div>
    </form>
  );
}
