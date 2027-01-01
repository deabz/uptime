"use client";
import { Download, Pause, Pencil, Play, RefreshCw } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { act, call, useApi } from "@/lib/api";
import { ago, dateTime, duration, ms, percent } from "@/lib/format";
import type { CheckRow, MonitorDetail, Series } from "@/lib/types";
import { ResponseChart } from "./charts";
import { DayStrip } from "./strip";
import { Button, cx, Dialog, Empty, Failed, LinkButton, Loading, PageHead, Panel, StatusMark, Tabs, useNow } from "./ui";

const RANGES = [["24h", "Day"], ["7d", "Week"], ["30d", "Month"], ["90d", "90 days"], ["1y", "Year"]] as const;
const DAYS = { "24h": 1, "7d": 7, "30d": 30, "90d": 90, "1y": 365 };
const sentence: Record<string, string> = { UP: "Responding normally", DOWN: "Not responding correctly", DEGRADED: "Responding, but slowly", PAUSED: "Checks are paused", PENDING: "Waiting for a clear result", MAINTENANCE: "In planned maintenance" };

export function MonitorPage({ id }: { id: string }) {
  const { data: m, error } = useApi<MonitorDetail>(`/monitors/${id}`, 10_000);
  const [range, setRange] = useState<keyof typeof DAYS>("24h");
  const { data: s } = useApi<Series>(`/monitors/${id}/series?range=${range}`, 20_000);
  const now = useNow(5000) ?? 0;
  if (error && !m) return <Failed error={error} />;
  if (!m) return <Loading rows={4} h="h-40" />;
  const paused = m.status === "PAUSED", day = 86_400_000;
  const expires = m.ssl && Math.floor((+new Date(m.ssl.validTo) - now) / day);
  const facts: [string, string][] = [["Last good check", m.lastSuccessAt ? dateTime(m.lastSuccessAt) : "None yet"], ["Last failed check", m.lastFailureAt ? dateTime(m.lastFailureAt) : "None"], ["Checked every", duration(m.intervalSeconds)], ["Counts as down after", `${m.failureThreshold} failed check${m.failureThreshold === 1 ? "" : "s"}`]];
  return (
    <>
      <PageHead title={m.name} sub={m.type === "http" ? <a href={m.target} target="_blank" rel="noreferrer" className="break-all hover:text-ink hover:underline">{m.target}</a> : m.target}>
        {!paused && <Button onClick={() => act(() => call("POST", `/monitors/${id}/check`), "Checking now", "/monitors")}><RefreshCw className="size-4" />Check now</Button>}
        <Button onClick={() => act(() => call("POST", `/monitors/${id}/${paused ? "resume" : "pause"}`), paused ? "Monitor resumed" : "Monitor paused", "/monitors", "/overview")}>{paused ? <Play className="size-4" /> : <Pause className="size-4" />}{paused ? "Resume" : "Pause"}</Button>
        <LinkButton href={`/monitors/${id}/edit`}><Pencil className="size-4" />Edit</LinkButton>
      </PageHead>

      <div className={cx("mb-4 flex flex-wrap items-center gap-x-5 gap-y-1 rounded-2xl border px-5 py-4 transition-colors duration-500", m.status === "DOWN" ? "border-down/45 bg-down/10" : m.status === "DEGRADED" ? "border-slow/40 bg-slow/[.07]" : "border-line bg-coal")}>
        <StatusMark status={m.status} className="title !text-lg" /><span className="text-dim">{m.status === "DOWN" || (m.lastError && !paused) ? m.lastError : sentence[m.status]}</span><span className="num ml-auto text-sm text-faint">{m.lastCheckedAt ? `For ${duration((now - +new Date(m.statusChangedAt)) / 1000)}, checked ${ago(m.lastCheckedAt, now)}` : "Not checked yet"}</span>
      </div>

      <Panel title="Uptime" className="mb-4">
        <dl className="mb-6 grid grid-cols-3 gap-y-4 sm:grid-cols-5">{([["24 hours", "d1"], ["7 days", "d7"], ["30 days", "d30"], ["90 days", "d90"], ["1 year", "d365"]] as const).map(([k, v]) => <div key={k}><dt className="text-[13px] text-faint">{k}</dt><dd className="title num text-lg sm:text-xl">{percent(m.uptime[v])}</dd></div>)}</dl>
        <DayStrip days={m.daily} />
      </Panel>

      <Panel title="Response time" className="mb-4" aside={<Tabs label="Time range" value={range} onChange={setRange} options={RANGES} />}>
        {!s ? <div className="skeleton h-[280px]" /> : s.points.length ? <>
          <dl className="mb-4 flex flex-wrap gap-x-8 gap-y-2 text-sm">{[["Average", s.summary.avg], ["Fastest", s.summary.min], ["Slowest", s.summary.max]].map(([k, v]) => <div key={String(k)} className="flex gap-2"><dt className="text-faint">{k}</dt><dd className="num font-semibold">{ms(v as number | null)}</dd></div>)}<div className="flex gap-2"><dt className="text-faint">Checks</dt><dd className="num font-semibold">{s.summary.checks.toLocaleString("en-GB")}, {s.summary.failures} failed</dd></div></dl>
          <ResponseChart points={s.points} days={DAYS[range]} outages={m.incidents.map((i) => ({ from: i.startedAt, to: i.resolvedAt }))} maintenance={m.maintenance.map((w) => ({ from: w.startsAt, to: w.endsAt }))} />
          {(m.incidents.length > 0 || m.maintenance.length > 0) && <div className="mt-3 flex gap-5 text-[13px] text-dim">{m.incidents.length > 0 && <span className="flex items-center gap-2"><span className="size-3 rounded-[3px] bg-down/50" />Outage</span>}{m.maintenance.length > 0 && <span className="flex items-center gap-2"><span className="size-3 rounded-[3px] bg-maint/40" />Planned maintenance</span>}</div>}
        </> : <Empty title="No checks in this range">The chart fills in as checks run.</Empty>}
      </Panel>

      <div className="mb-4 grid items-start gap-4 [&>*]:min-w-0 lg:grid-cols-2">
        <Panel title="Details"><dl className="divide-y divide-line text-sm">{facts.map(([k, v]) => <div key={k} className="flex justify-between gap-4 py-2.5"><dt className="text-faint">{k}</dt><dd className="text-right">{v}</dd></div>)}</dl></Panel>
        <Panel title="SSL certificate">{m.ssl ? <dl className="divide-y divide-line text-sm">{([["Status", <span key="s" className={m.ssl.trusted && expires! > 14 ? "text-up" : m.ssl.trusted && expires! >= 0 ? "text-slow" : "text-down"}>{!m.ssl.trusted ? `Not trusted (${m.ssl.trustError})` : expires! < 0 ? "Expired" : `Valid for ${expires} more days`}</span>], ["Expires", dateTime(m.ssl.validTo)], ["Issued to", m.ssl.subject], ["Issued by", m.ssl.issuer], ["Protocol", m.ssl.protocol ?? "Unknown"]] as [string, React.ReactNode][]).map(([k, v]) => <div key={k} className="flex justify-between gap-4 py-2.5"><dt className="text-faint">{k}</dt><dd className="min-w-0 truncate text-right">{v}</dd></div>)}</dl> : <Empty title="No certificate">{m.target.startsWith("https") ? "It'll show here after the next check." : "This monitor doesn't use HTTPS."}</Empty>}</Panel>
      </div>

      <Panel title="Incidents" className="mb-4">{m.incidents.length ? <ul className="divide-y divide-line text-sm">{m.incidents.slice(0, 10).map((i) => <li key={i.id}><Link href={`/incidents/${i.id}`} className="-mx-2 flex flex-wrap gap-x-4 gap-y-1 rounded-lg px-2 py-3 hover:bg-white/[.04]"><span className={cx("font-semibold", i.resolvedAt ? "text-dim" : "text-down")}>{i.resolvedAt ? "Resolved" : "Active"}</span><span className="min-w-0 flex-1">{i.reason}</span><span className="num text-dim">{duration((+new Date(i.resolvedAt ?? now) - +new Date(i.startedAt)) / 1000)}</span><span className="num text-faint">{dateTime(i.startedAt)}</span></Link></li>)}</ul> : <Empty title="No incidents">Nothing has gone wrong since you started watching this.</Empty>}</Panel>
      <Checks id={id} />
    </>
  );
}

const PHASES = [["dns", "DNS lookup", "#8b6cff"], ["connect", "Connect", "#4f8dff"], ["tls", "Secure handshake", "#35c98a"], ["firstByte", "Waiting for the server", "#f2b04a"], ["download", "Download", "#a9a7b6"]] as const;
function Checks({ id }: { id: string }) {
  const [filter, setFilter] = useState<"all" | "failed">("all"), [older, setOlder] = useState<CheckRow[]>([]), [next, setNext] = useState<number | null | undefined>(undefined), [open, setOpen] = useState<CheckRow | null>(null);
  const q = filter === "failed" ? "&failed=true" : "";
  const { data } = useApi<{ checks: CheckRow[]; next: number | null }>(`/monitors/${id}/checks?x=1${q}`, 10_000);
  const seen = new Set(data?.checks.map((c) => c.id)), rows = [...(data?.checks ?? []), ...older.filter((c) => !seen.has(c.id))];
  const [all, setAll] = useState(false), visible = all ? rows : rows.slice(0, 12);
  const cursor = next === undefined ? data?.next : next;
  return (
    <Panel title="Every check" aside={<div className="flex flex-wrap items-center gap-2"><Tabs label="Filter checks" value={filter} onChange={(v) => { setFilter(v); setOlder([]); setNext(undefined); }} options={[["all", "All"], ["failed", "Failed"]]} /><a href={`/api/v1/monitors/${id}/export.csv`} className="inline-flex h-8 items-center gap-2 rounded-[10px] px-3 text-[13px] font-semibold text-dim hover:text-ink"><Download className="size-4" />CSV</a></div>}>
      {!data ? <Loading rows={3} h="h-10" /> : !rows.length ? <Empty title={filter === "failed" ? "No failed checks" : "No checks yet"} /> : <ul className="text-sm">{visible.map((c) => (
        <li key={c.id} className="border-b border-line last:border-0"><button type="button" onClick={() => setOpen(c)} className="-mx-2 flex w-[calc(100%+1rem)] items-center gap-3 rounded-lg px-2 py-2.5 text-left hover:bg-white/[.04]"><StatusMark status={c.ok ? (c.status === "DEGRADED" ? "DEGRADED" : "UP") : c.status === "MAINTENANCE" ? "MAINTENANCE" : "DOWN"} label={false} /><span className="num shrink-0 text-dim">{dateTime(c.checkedAt)}</span><span className="min-w-0 flex-1 truncate max-sm:hidden">{c.errorMessage ?? (c.httpStatus ? `HTTP ${c.httpStatus}` : "Passed")}</span><span className="num ml-auto shrink-0">{c.ok ? ms(c.responseMs) : "Failed"}</span></button></li>))}</ul>}
      {!all && rows.length > 12 && <Button size="sm" className="mt-4" onClick={() => setAll(true)}>Show {rows.length - 12} more</Button>}
      {all && cursor && <Button size="sm" className="mt-4" onClick={async () => { const r = await call<{ checks: CheckRow[]; next: number | null }>("GET", `/monitors/${id}/checks?before=${cursor}${q}`); setOlder((o) => [...o, ...r.checks]); setNext(r.next); }}>Show older checks</Button>}
      <Dialog open={!!open} onClose={() => setOpen(null)} title={open?.ok ? "Check passed" : "Check failed"}>{open && <CheckDetail c={open} />}</Dialog>
    </Panel>
  );
}
function CheckDetail({ c }: { c: CheckRow }) {
  const parts = PHASES.flatMap(([k, label, colour]) => (c.timings?.[k] === undefined ? [] : [{ label, colour, v: c.timings[k]! }])), total = parts.reduce((a, p) => a + p.v, 0) || 1;
  const rows: [string, React.ReactNode][] = [["Time", dateTime(c.checkedAt)], ["HTTP status", c.httpStatus ?? "None received"], ["Total time", c.responseMs === null ? "No response" : ms(c.responseMs)], ["Server address", c.ip ?? "Unknown"], ["Checked from", c.region]];
  return (
    <>{c.errorMessage && <p className="mb-4 rounded-xl border border-down/30 bg-down/10 px-3 py-2.5 text-sm break-words">{c.errorMessage} <span className="text-faint">({c.errorCode})</span></p>}
      <dl className="divide-y divide-line text-sm">{rows.map(([k, v]) => <div key={k} className="flex justify-between gap-4 py-2.5"><dt className="text-faint">{k}</dt><dd className="num text-right">{v}</dd></div>)}</dl>
      {parts.length > 0 && <div className="mt-5"><div className="mb-3 text-sm font-semibold">Where the time went</div><div className="grid gap-2 text-[13px]">{parts.map((p, i) => <div key={p.label} className="grid grid-cols-[9.5rem_1fr_3.6rem] items-center gap-2"><span className="text-dim">{p.label}</span><span className="h-2 rounded-full bg-white/[.06]"><span className="block h-2 min-w-[3px] rounded-full" style={{ marginLeft: `${Math.min(98, (parts.slice(0, i).reduce((a, x) => a + x.v, 0) / total) * 100)}%`, width: `${(p.v / total) * 100}%`, background: p.colour }} /></span><span className="num text-right">{ms(p.v)}</span></div>)}</div></div>}
      {!!c.redirects?.length && <div className="mt-5 text-sm"><div className="mb-1 font-semibold">Redirected to</div>{c.redirects.map((u, i) => <div key={i} className="break-all text-dim">{u}</div>)}</div>}</>
  );
}
