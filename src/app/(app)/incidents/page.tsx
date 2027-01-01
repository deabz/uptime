"use client";
import { Download } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { Button, cx, Empty, Failed, Input, Loading, PageHead, Panel, Tabs, useNow } from "@/components/ui";
import { call, useApi } from "@/lib/api";
import { dateTime, duration } from "@/lib/format";
import type { IncidentView } from "@/lib/types";

type Page = { incidents: IncidentView[]; next: string | null };
export default function Incidents() {
  const [state, setState] = useState<"all" | "active" | "resolved">("all"), [q, setQ] = useState(""), [older, setOlder] = useState<Page | null>(null);
  const query = `/incidents?state=${state}&q=${encodeURIComponent(q)}`;
  const { data, error } = useApi<Page>(query, 15_000);
  const now = useNow(5000) ?? 0;
  const first = new Set(data?.incidents.map((i) => i.id)), rows = [...(data?.incidents ?? []), ...(older?.incidents.filter((i) => !first.has(i.id)) ?? [])], next = older ? older.next : data?.next;
  return (
    <>
      <PageHead title="Incidents" sub="One entry for each confirmed outage."><a href="/api/v1/incidents/export.csv" className="inline-flex h-10 items-center gap-2 rounded-[10px] border border-line-2 px-4 text-sm font-semibold hover:bg-white/[.08]"><Download className="size-4" />Export CSV</a></PageHead>
      <div className="mb-4 flex flex-wrap gap-2"><Tabs label="Filter incidents" value={state} onChange={(v) => { setState(v); setOlder(null); }} options={[["all", "All"], ["active", "Active"], ["resolved", "Resolved"]]} /><Input aria-label="Search by monitor name" placeholder="Search by monitor name" className="max-w-xs" value={q} onChange={(e) => { setQ(e.target.value); setOlder(null); }} /></div>
      {error && !data ? <Failed error={error} /> : !data ? <Loading rows={5} h="h-16" /> : !rows.length ? <Panel><Empty title={q || state !== "all" ? "No incidents match" : "No incidents yet"}>{q || state !== "all" ? "Try a different filter." : "When a site is confirmed down, its full timeline appears here."}</Empty></Panel> : (
        <Panel><ul className="divide-y divide-line">{rows.map((i) => (
          <li key={i.id}><Link href={`/incidents/${i.id}`} className="-mx-3 grid gap-x-5 gap-y-1 rounded-xl px-3 py-3.5 text-sm hover:bg-white/[.04] sm:grid-cols-[5rem_1fr_auto]">
            <span className={cx("font-semibold", i.resolvedAt ? "text-dim" : "text-down")}>{i.resolvedAt ? "Resolved" : "Active"}</span><span className="min-w-0"><span className="font-semibold">{i.monitorName}</span><span className="block break-words text-dim">{i.description || i.reason}</span></span>
            <span className="num sm:text-right"><span className="font-semibold">{duration((+new Date(i.resolvedAt ?? now) - +new Date(i.startedAt)) / 1000)}</span><span className="block text-faint max-sm:inline max-sm:ml-3">{dateTime(i.startedAt)}</span></span></Link></li>))}</ul>
          {next && <Button size="sm" className="mt-4" onClick={async () => { const r = await call<Page>("GET", `${query}&before=${encodeURIComponent(next)}`); setOlder((o) => ({ incidents: [...(o?.incidents ?? []), ...r.incidents], next: r.next })); }}>Show older incidents</Button>}</Panel>)}
    </>
  );
}
