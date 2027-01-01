"use client";
import { AnimatePresence, motion } from "motion/react";
import { Check, Pause, Pencil, Play, Plus, RefreshCw, Search, Trash2 } from "lucide-react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { act, call, useApi } from "@/lib/api";
import { ago, duration, host, ms, percent, shortTime } from "@/lib/format";
import type { Account, ChannelView, DeliveryView, Gap, MonitorCard, Overview } from "@/lib/types";
import { CheckStrip, DayGrid } from "./strip";
import { Button, Confirm, Count, cx, Dialog, Failed, Field, Input, LinkButton, PageHead, Panel, Select, StatusMark, useNow } from "./ui";

export function Dashboard() {
  const { data: monitors, error } = useApi<MonitorCard[]>("/monitors", 10_000);
  const { data: o } = useApi<Overview>("/overview", 10_000);
  const { data: sent } = useApi<DeliveryView[]>("/deliveries?limit=6", 15_000);
  const [q, setQ] = useState(""), [status, setStatus] = useState(""), [tag, setTag] = useState("");
  const [picked, setPicked] = useState<Set<string>>(new Set()), [bulk, setBulk] = useState<"group" | "tag" | "delete" | null>(null);
  const now = useNow(5000) ?? 0;
  const tags = useMemo(() => [...new Set(monitors?.flatMap((m) => m.tags) ?? [])].sort(), [monitors]);
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase(), rank: Record<string, number> = { DOWN: 0, DEGRADED: 1 };
    return (monitors ?? []).filter((m) => (!s || `${m.name} ${m.target} ${m.groupName ?? ""} ${m.tags.join(" ")}`.toLowerCase().includes(s)) && (!status || m.status === status) && (!tag || m.tags.includes(tag)))
      .sort((a, b) => (rank[a.status] ?? 2) - (rank[b.status] ?? 2));
  }, [monitors, q, status, tag]);
  const groups = useMemo(() => { const g = new Map<string, MonitorCard[]>(); for (const m of shown) g.set(m.groupName ?? "", [...(g.get(m.groupName ?? "") ?? []), m]); return [...g].sort(([a], [b]) => (a === "" ? 1 : b === "" ? -1 : a.localeCompare(b))); }, [shown]);

  if (error && !monitors) return <Failed error={error} />;
  if (!monitors || !o) return <DashboardSkeleton />;
  if (!monitors.length) return <Onboarding />;

  const ids = [...picked].filter((id) => monitors.some((m) => m.id === id));
  const run = async (action: string, done: string, value?: string) => { if (await act(() => call("POST", "/monitors/bulk", { action, ids, value }), done, "/monitors", "/overview")) setPicked(new Set()); };
  const n = (s: string) => o.counts[s] ?? 0;
  const sites = (c: number) => `${c} site${c === 1 ? "" : "s"}`;
  const headline = n("DOWN") ? `${n("DOWN")} of ${sites(o.total)} ${n("DOWN") === 1 ? "is" : "are"} down` : n("DEGRADED") ? `Everything's up, ${n("DEGRADED")} running slow` : n("UP") === o.total ? (o.total === 1 ? "Your site is up" : `All ${o.total} sites are up`) : n("UP") ? `${sites(n("UP"))} up, none down` : n("PENDING") ? "Waiting for the first check" : "Nothing is being checked right now";
  const stats: [string, React.ReactNode][] = [
    ["Uptime, 30 days", o.uptime30d === null ? "No data" : <Count key="u" value={o.uptime30d} format={percent} />], ["Average response", o.avgResponseMs === null ? "No data" : <Count key="r" value={o.avgResponseMs} format={ms} />],
    ["Active incidents", <Count key="a" value={o.incidentsActive} />], ["Incidents in total", <Count key="t" value={o.incidentsTotal} />],
  ];
  return (
    <>
      <PageHead title={<AnimatePresence mode="wait" initial={false}><motion.span key={headline} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.18 }} className="block">{headline}</motion.span></AnimatePresence>}>
        <LinkButton look="primary" href="/monitors/new"><Plus className="size-4" />Add monitor</LinkButton>
      </PageHead>

      <dl className="mb-7 grid grid-cols-2 border-y border-line lg:grid-cols-4">{stats.map(([k, v], i) => <div key={k} className={cx("py-4 pr-4", i % 2 === 1 && "pl-5 border-l border-line", i > 0 && "lg:border-l lg:border-line lg:pl-5", i > 1 && "max-lg:border-t max-lg:border-line")}><dt className="text-[13px] text-faint">{k}</dt><dd className="title num mt-0.5 text-xl">{v}</dd></div>)}</dl>

      {o.active.length > 0 && <div className="mb-7 grid gap-2">{o.active.map((i) => (
        <Link key={i.id} href={`/incidents/${i.id}`} className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl border border-down/35 bg-down/10 px-4 py-3 text-sm transition-colors hover:bg-down/15"><StatusMark status="DOWN" /><span className="font-semibold">{i.name}</span><span className="text-dim">{i.reason}</span><span className="num ml-auto text-dim">for {duration((now - +new Date(i.startedAt)) / 1000)}</span></Link>))}</div>}

      <Gaps gaps={o.gaps} />
      <Panel title="Last 24 hours" className="mb-7"><DayGrid grid={o.grid} gaps={o.gaps} rows={[...monitors].filter((m) => m.status !== "PAUSED" || o.grid[m.id]).sort((a, b) => Number(b.status === "DOWN") - Number(a.status === "DOWN")).slice(0, 15)} />{monitors.length > 15 && <p className="mt-3 text-sm text-faint">Showing 15 of {monitors.length} monitors.</p>}</Panel>

      <div className="mb-5 flex flex-wrap gap-2">
        <div className="relative min-w-48 flex-1"><Search className="absolute top-3 left-3 size-4 text-faint" aria-hidden /><Input aria-label="Search monitors" placeholder="Search by name, address, group or tag" value={q} onChange={(e) => setQ(e.target.value)} className="pl-9" /></div>
        <Select aria-label="Filter by status" className="!w-auto" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">Any status</option>{[["UP", "Up"], ["DOWN", "Down"], ["DEGRADED", "Slow"], ["MAINTENANCE", "Maintenance"], ["PAUSED", "Paused"], ["PENDING", "Waiting"]].map(([v, t]) => <option key={v} value={v}>{t}{o.counts[v] ? ` (${o.counts[v]})` : ""}</option>)}</Select>
        {tags.length > 0 && <Select aria-label="Filter by tag" className="!w-auto max-w-full" value={tag} onChange={(e) => setTag(e.target.value)}><option value="">Any tag</option>{tags.map((t) => <option key={t}>{t}</option>)}</Select>}
      </div>

      <AnimatePresence>{ids.length > 0 && (
        <motion.div initial={{ opacity: 0, y: 20 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 20 }} className="glass fixed inset-x-4 bottom-18 z-20 lg:bottom-4 mx-auto flex w-fit max-w-[calc(100%-2rem)] flex-wrap items-center gap-1 rounded-2xl !bg-lift/90 p-2 shadow-2xl">
          <span className="num px-3 text-sm font-semibold">{ids.length} selected</span>
          <Button size="sm" look="ghost" onClick={() => run("pause", "Monitors paused")}>Pause</Button><Button size="sm" look="ghost" onClick={() => run("resume", "Monitors resumed")}>Resume</Button><Button size="sm" look="ghost" onClick={() => setBulk("group")}>Group</Button><Button size="sm" look="ghost" onClick={() => setBulk("tag")}>Tag</Button><Button size="sm" look="ghost" className="!text-down" onClick={() => setBulk("delete")}>Delete</Button><Button size="sm" look="ghost" onClick={() => setPicked(new Set())}>Clear</Button>
        </motion.div>)}</AnimatePresence>
      <BulkValue kind={bulk === "group" || bulk === "tag" ? bulk : null} count={ids.length} onClose={() => setBulk(null)} onSave={(v) => run(bulk!, bulk === "group" ? "Group updated" : "Tag added", v)} />
      <Confirm open={bulk === "delete"} onClose={() => setBulk(null)} title={`Delete ${ids.length} monitor${ids.length === 1 ? "" : "s"}?`} action="Delete monitors" onConfirm={() => run("delete", "Monitors deleted")}>Their history and incidents are deleted too. This can&rsquo;t be undone.</Confirm>

      {!shown.length && <p className="py-10 text-dim">No monitors match. <button type="button" className="font-semibold text-ink underline underline-offset-4" onClick={() => { setQ(""); setStatus(""); setTag(""); }}>Clear filters</button></p>}
      {groups.map(([g, list]) => (
        <section key={g} className="mb-7">{(g || groups.length > 1) && <h2 className="title mb-3 text-base">{g || "Ungrouped"}</h2>}
          <div className="grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(min(100%,21rem),1fr))]"><AnimatePresence mode="popLayout">{list.map((m) => <Card key={m.id} m={m} now={now} picked={picked.has(m.id)} onPick={() => setPicked((p) => { const s = new Set(p); if (!s.delete(m.id)) s.add(m.id); return s; })} />)}</AnimatePresence></div>
        </section>))}

      <div className="mt-10 grid gap-3 lg:grid-cols-2">
        <Panel title="Recent checks"><ul className="divide-y divide-line text-sm">{o.activity.map((a) => <li key={a.id} className="flex items-center gap-3 py-2"><StatusMark status={a.ok ? (a.status === "DEGRADED" ? "DEGRADED" : "UP") : "DOWN"} label={false} /><Link href={`/monitors/${a.monitorId}`} className="min-w-0 truncate font-medium hover:underline">{a.name}</Link><span className="num ml-auto shrink-0 text-dim">{a.ok ? ms(a.responseMs) : a.httpStatus ? `HTTP ${a.httpStatus}` : "Failed"}</span><span className="num w-16 shrink-0 text-right text-faint">{ago(a.at, now)}</span></li>)}</ul></Panel>
        <Panel title="Recent alerts" aside={<Link href="/notifications" className="text-sm text-dim hover:text-ink">All alerts</Link>}>{sent?.length ? <ul className="divide-y divide-line text-sm">{sent.map((d) => <DeliveryRow key={d.id} d={d} now={now} />)}</ul> : <p className="py-2 text-sm text-dim">No alerts sent yet. You&rsquo;ll see each one here, with whether it was accepted.</p>}</Panel>
      </div>
    </>
  );
}

/** Same shape as the page it stands in for, so nothing jumps when the data lands. */
function DashboardSkeleton() {
  return (
    <div role="status" aria-label="Loading your monitors">
      <div className="mb-7 flex justify-between"><div className="skeleton h-11 w-72 max-w-[60%]" /><div className="skeleton h-10 w-32" /></div>
      <div className="mb-7 grid grid-cols-2 gap-5 border-y border-line py-4 lg:grid-cols-4">{[0, 1, 2, 3].map((i) => <div key={i}><div className="skeleton mb-2 h-3 w-24" /><div className="skeleton h-6 w-16" /></div>)}</div>
      <div className="skeleton mb-7 h-52 !rounded-2xl" /><div className="grid gap-3 [grid-template-columns:repeat(auto-fit,minmax(min(100%,21rem),1fr))]">{[0, 1, 2].map((i) => <div key={i} className="skeleton h-52 !rounded-2xl" />)}</div>
    </div>
  );
}

/** A monitor that was off can't claim everything was fine, so it says so. */
function Gaps({ gaps }: { gaps: Gap[] }) {
  if (!gaps.length) return null;
  const total = gaps.reduce((a, g) => a + (+new Date(g.endedAt) - +new Date(g.startedAt)) / 1000, 0), one = gaps.length === 1 ? gaps[0] : null;
  return (
    <div role="status" className="mb-7 rounded-xl border border-slow/35 bg-slow/[.07] px-4 py-3 text-sm"><span className="font-semibold">Nothing was checked for {duration(total)} in the last day{one ? `, from ${shortTime(one.startedAt)} to ${shortTime(one.endedAt)}` : `, across ${gaps.length} gaps`}.</span> <span className="text-dim">The server was off or asleep, so outages then would have been missed. That time isn&rsquo;t counted in your uptime.</span></div>
  );
}

const KIND: Record<string, string> = { down: "Down", recovery: "Recovered", ssl: "Certificate", test: "Test" };
const SENT: Record<string, [string, string]> = { pending: ["Trying", "text-slow"], sent: ["Sent", "text-up"], delivered: ["Delivered", "text-up"], failed: ["Failed", "text-down"] };
export function DeliveryRow({ d, now, retry }: { d: DeliveryView; now: number; retry?: boolean }) {
  return (
    <li className="py-2.5"><div className="flex items-center gap-3"><span className="min-w-0 truncate"><span className="font-medium">{KIND[d.kind]}{d.kind !== "test" && `: ${d.monitorName}`}</span> <span className="text-faint">to {d.channelLabel}</span></span>
      <span className={cx("ml-auto shrink-0 font-semibold", SENT[d.status][1])}>{SENT[d.status][0]}</span><span className="num w-16 shrink-0 text-right text-faint">{ago(d.createdAt, now)}</span></div>
      {d.lastError && <div className="mt-1 flex flex-wrap items-center gap-3 text-[13px] text-dim"><span className="min-w-0 break-words">{d.lastError}{d.status === "pending" && ` Attempt ${d.attempts} of 6.`}</span>{retry && d.status === "failed" && d.kind !== "test" && <Button size="sm" onClick={() => act(() => call("POST", `/deliveries/${d.id}/retry`), "Trying again", "/deliveries")}>Send again</Button>}</div>}</li>
  );
}

function Card({ m, now, picked, onPick }: { m: MonitorCard; now: number; picked: boolean; onPick: () => void }) {
  const paused = m.status === "PAUSED";
  const tool = "rounded-lg p-2 text-faint transition-colors hover:bg-white/8 hover:text-ink";
  const [del, setDel] = useState(false);
  return (
    <motion.article layout="position" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, scale: 0.97 }}
      className={cx("group relative rounded-2xl border bg-coal p-5 transition-colors duration-500", m.status === "DOWN" ? "border-down/45 bg-[linear-gradient(180deg,rgb(255_92_108/.09),transparent_60%)]" : picked ? "border-violet" : "border-line hover:border-line-2")}>
      <div className="flex items-start gap-3">
        <button type="button" role="checkbox" aria-checked={picked} aria-label={`Select ${m.name}`} onClick={onPick} className={cx("relative z-[1] mt-1 grid size-[18px] shrink-0 place-items-center rounded-[5px] border", picked ? "border-violet bg-violet-deep" : "border-line-2 hover:border-white/40")}>{picked && <Check className="size-3" />}</button>
        <div className="min-w-0 flex-1"><Link href={`/monitors/${m.id}`} className="title block truncate text-[17px] after:absolute after:inset-0 after:rounded-2xl">{m.name}</Link><div className="truncate text-sm text-faint">{m.type === "http" ? host(m.target) : m.target}</div></div>
        <StatusMark status={m.status} />
      </div>
      <CheckStrip ticks={m.ticks} className={cx("relative z-[1] mt-5", paused && "opacity-40")} />
      <div className="mt-4 flex items-center gap-5 text-sm"><span className="num"><span className="text-faint">Response </span>{ms(m.lastResponseMs)}</span><span className="num"><span className="text-faint max-sm:hidden">30 days </span>{percent(m.uptime?.d30)}</span><span className="num ml-auto text-faint">{m.lastCheckedAt ? ago(m.lastCheckedAt, now) : "Not checked yet"}</span></div>
      <div className="relative z-[1] mt-3 -mb-2 flex items-center border-t border-line pt-2">
        <div className="flex min-w-0 flex-1 gap-1.5 overflow-hidden">{m.tags.map((t) => <span key={t} className="truncate rounded-md bg-white/[.07] px-2 py-0.5 text-xs text-dim">{t}</span>)}</div>
        {!paused && <button type="button" className={tool} title="Check now" aria-label={`Check ${m.name} now`} onClick={() => act(() => call("POST", `/monitors/${m.id}/check`), "Checking now", "/monitors")}><RefreshCw className="size-4" /></button>}
        <button type="button" className={tool} title={paused ? "Resume" : "Pause"} aria-label={`${paused ? "Resume" : "Pause"} ${m.name}`} onClick={() => act(() => call("POST", `/monitors/${m.id}/${paused ? "resume" : "pause"}`), paused ? "Monitor resumed" : "Monitor paused", "/monitors", "/overview")}>{paused ? <Play className="size-4" /> : <Pause className="size-4" />}</button>
        <Link className={tool} title="Edit" aria-label={`Edit ${m.name}`} href={`/monitors/${m.id}/edit`}><Pencil className="size-4" /></Link>
        <button type="button" className={tool} title="Delete" aria-label={`Delete ${m.name}`} onClick={() => setDel(true)}><Trash2 className="size-4" /></button>
      </div>
      <Confirm open={del} onClose={() => setDel(false)} title={`Delete ${m.name}?`} action="Delete monitor" onConfirm={() => act(() => call("DELETE", `/monitors/${m.id}`), "Monitor deleted", "/monitors", "/overview")}>Its history and incidents are deleted too. This can&rsquo;t be undone.</Confirm>
    </motion.article>
  );
}

function BulkValue({ kind, count, onClose, onSave }: { kind: "group" | "tag" | null; count: number; onClose: () => void; onSave: (v: string) => Promise<void> }) {
  return (
    <Dialog open={!!kind} onClose={onClose} title={kind === "tag" ? "Add a tag" : "Move to a group"}>
      <form className="grid gap-4" onSubmit={async (e) => { e.preventDefault(); await onSave(String(new FormData(e.currentTarget).get("v"))); onClose(); }}>
        <Field label={kind === "tag" ? "Tag" : "Group name"} hint={`Applies to ${count} monitor${count === 1 ? "" : "s"}.${kind === "group" ? " Leave empty to ungroup." : ""}`}>{(p) => <Input {...p} name="v" maxLength={kind === "tag" ? 30 : 60} required={kind === "tag"} autoFocus />}</Field>
        <Button type="submit" look="primary">{kind === "tag" ? "Add tag" : "Move monitors"}</Button>
      </form>
    </Dialog>
  );
}

/** First visit: three real steps, ticked off by real state. */
function Onboarding() {
  const { data: account } = useApi<Account>("/account", 5000);
  const { data: channels } = useApi<ChannelView[]>("/channels", 5000);
  const steps = [
    { done: false, t: "Add the first site to watch", d: "Paste its address. The first check runs within seconds.", a: <LinkButton look="primary" href="/monitors/new"><Plus className="size-4" />Add monitor</LinkButton> },
    { done: !!account?.emailVerified, t: "Confirm your email", d: account?.server.email === false ? "Email isn't set up on this server yet. You can add another kind of alert instead." : `We sent a link to ${account?.email ?? "your inbox"}. Alerts start once you've opened it.`, a: null },
    { done: !!channels?.some((c) => c.type !== "email" && c.verified), t: "Add a second way to reach you", d: "A text or a Discord message, in case you miss the email.", a: <LinkButton href="/notifications">Set up alerts</LinkButton> },
  ];
  return (
    <div className="max-w-2xl"><PageHead title={`Hello${account ? `, ${account.name.split(" ")[0]}` : ""}. What should we watch?`} />
      <ol>{steps.map((s, i) => <motion.li key={s.t} initial={{ opacity: 0, x: -10 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: 0.08 * i }} className="relative flex gap-5 pb-9 last:pb-0">
        {i < 2 && <span className="absolute top-9 bottom-0 left-[17px] w-px bg-line-2" aria-hidden />}
        <span className={cx("num grid size-9 shrink-0 place-items-center rounded-full border font-semibold", s.done ? "border-up bg-up/15 text-up" : "border-line-2 text-dim")}>{s.done ? <Check className="size-4" aria-label="Done" /> : i + 1}</span>
        <div className="pt-1"><h2 className="title text-lg">{s.t}</h2><p className="mt-1 mb-3 text-dim">{s.d}</p>{!s.done && s.a}</div></motion.li>)}</ol></div>
  );
}
