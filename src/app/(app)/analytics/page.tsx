"use client";
import { CircleAlert, CircleCheck, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { DowntimeBars, TrendLine } from "@/components/charts";
import { Count, cx, Empty, Failed, Loading, PageHead, Panel, Tabs } from "@/components/ui";
import { useApi } from "@/lib/api";
import { duration, ms, percent } from "@/lib/format";
import type { Analytics } from "@/lib/types";

const CAUSES: Record<string, string> = { HTTP_STATUS: "Wrong status code", TIMEOUT: "Timed out", DNS_FAILURE: "DNS lookup failed", CONNECTION_REFUSED: "Connection refused", CONNECTION_RESET: "Connection dropped", UNREACHABLE: "Unreachable", SSL_EXPIRED: "Certificate expired", SSL_INVALID: "Certificate not trusted", TLS_ERROR: "Secure connection failed", KEYWORD: "Text rule failed", JSON_ASSERTION: "JSON rule failed", JSON_INVALID: "Invalid JSON", DNS_MISMATCH: "DNS value changed", TOO_MANY_REDIRECTS: "Too many redirects", UNKNOWN: "Other" };
const ICON = { bad: [CircleAlert, "text-down"], warn: [TriangleAlert, "text-slow"], good: [CircleCheck, "text-up"] } as const;
export default function AnalyticsPage() {
  const [range, setRange] = useState<"7d" | "30d" | "90d" | "1y">("30d");
  const { data: a, error } = useApi<Analytics>(`/analytics?range=${range}`, 60_000);
  const top = Math.max(1, ...(a?.causes.map((c) => c.count) ?? []));
  return (
    <>
      <PageHead title="Analytics"><Tabs label="Time range" value={range} onChange={setRange} options={[["7d", "7 days"], ["30d", "30 days"], ["90d", "90 days"], ["1y", "1 year"]]} /></PageHead>
      {error && !a ? <Failed error={error} /> : !a ? <Loading rows={4} h="h-40" /> : !a.checks ? <Panel><Empty title="No data in this range yet">Add a monitor and come back once a few checks have run.</Empty></Panel> : <div className="grid gap-4">
        <dl className="grid grid-cols-2 gap-y-5 border-y border-line py-5 lg:grid-cols-5">{([["Uptime", a.uptime === null ? "No data" : <Count key="u" value={a.uptime} format={percent} />], ["Average response", a.avgResponseMs === null ? "No data" : <Count key="r" value={a.avgResponseMs} format={ms} />], ["Incidents", <Count key="i" value={a.incidents} />], ["Total downtime", a.downtimeSeconds ? duration(a.downtimeSeconds) : "None"], ["Longest outage", a.longest ? <Link key="l" href={`/incidents/${a.longest.id}`} className="underline decoration-white/25 underline-offset-4 hover:decoration-white" title={String(a.longest.name)}>{duration(a.longest.seconds)}</Link> : "None"]] as [string, React.ReactNode][]).map(([k, v]) => <div key={k}><dt className="text-[13px] text-faint">{k}</dt><dd className="title num mt-0.5 text-xl">{v}</dd></div>)}</dl>
        <Panel title="What stands out">{a.insights.length ? <ul className="divide-y divide-line">{a.insights.map((i) => { const [Icon, c] = ICON[i.severity]; return <li key={i.title} className="flex gap-4 py-3.5"><Icon className={cx("mt-0.5 size-5 shrink-0", c)} aria-hidden /><div><div className="font-semibold">{i.monitorId ? <Link href={`/monitors/${i.monitorId}`} className="hover:underline">{i.title}</Link> : i.title}</div><div className="text-sm text-dim">{i.detail}</div></div></li>; })}</ul> : <Empty title="Nothing unusual">We look for repeat outages, failures at the same hour, slowdowns against last week, and sites that wobble without going down.</Empty>}</Panel>
        <div className="grid gap-4 lg:grid-cols-2"><Panel title="Response time">{a.series.some((s) => s.avg !== null) ? <TrendLine data={a.series} /> : <Empty title="No successful checks" />}</Panel><Panel title="Downtime">{a.series.some((s) => s.downSeconds > 0) ? <DowntimeBars data={a.series} /> : <Empty title="No downtime in this range" />}</Panel></div>
        <Panel title="Least reliable first"><div className="overflow-x-auto"><table className="w-full min-w-[34rem] text-sm"><thead className="text-left text-faint"><tr>{["Monitor", "Uptime", "Downtime", "Incidents", "Average response"].map((h, i) => <th key={h} className={cx("pb-2 font-medium", i > 0 && "text-right")}>{h}</th>)}</tr></thead><tbody className="divide-y divide-line">{a.monitors.map((m) => <tr key={m.id}><td className="py-2.5 pr-4"><Link href={`/monitors/${m.id}`} className="font-semibold hover:underline">{m.name}</Link></td><td className="text-right">{percent(m.uptime)}</td><td className="text-right">{m.downSeconds ? duration(m.downSeconds) : "None"}</td><td className="text-right">{m.incidents}</td><td className="text-right">{ms(m.avg)}</td></tr>)}</tbody></table></div></Panel>
        <div className="grid items-start gap-4 lg:grid-cols-2">
          <Panel title="Why sites went down">{a.causes.length ? <ul className="grid gap-3 text-sm">{a.causes.map((c) => <li key={c.code}><div className="mb-1 flex justify-between"><span>{CAUSES[c.code] ?? c.code}</span><span className="num text-dim">{c.count}</span></div><div className="h-2 rounded-full bg-white/[.06]"><div className="h-2 rounded-full bg-violet" style={{ width: `${(c.count / top) * 100}%` }} /></div></li>)}</ul> : <Empty title="No outages in this range" />}</Panel>
          <Panel title="Month by month"><ul className="divide-y divide-line text-sm">{[...a.months].reverse().map((m) => <li key={String(m.month)} className="num flex justify-between py-2.5"><span>{new Date(`${m.month}-01`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" })}</span><span className="font-semibold">{percent(m.uptime)}</span></li>)}</ul></Panel>
        </div>
      </div>}
    </>
  );
}
