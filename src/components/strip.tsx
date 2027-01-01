"use client";
import { motion } from "motion/react";
import { useState } from "react";
import Link from "next/link";
import { dateTime, duration, ms, shortTime } from "@/lib/format";
import type { Day, Gap } from "@/lib/types";
import type { GridCell, Tick } from "@/server/stats";
import { cx, STATUS, useNow } from "./ui";

/** One tick per check. Height is response time; a failed check is a full-height red bar. */
export function CheckStrip({ ticks, slots = 48, className }: { ticks: Tick[]; slots?: number; className?: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const shown = ticks.slice(-slots);
  const sorted = shown.filter((t) => t.ms !== null).map((t) => t.ms!).sort((a, b) => a - b);
  const top = Math.max(1, (sorted[Math.floor(sorted.length / 2)] ?? 1) * 1.9); // scaled to the typical check, so a slow one stands out without flattening the rest
  const pad = slots - shown.length, h = hover === null ? null : shown[hover];
  const failures = shown.filter((t) => t.s === "DOWN").length;
  return (
    <div className={cx("relative", className)} onPointerLeave={() => setHover(null)} role="img" aria-label={shown.length ? `Last ${shown.length} checks, ${failures} failed` : "No checks yet"}>
      <div className="flex h-10 items-end gap-[2px]">
        {Array.from({ length: pad }, (_, i) => <span key={`e${i}`} className="h-1 min-w-0 flex-1 rounded-[1px] bg-white/[.07]" />)}
        {shown.map((t, i) => {
          const bad = t.s === "DOWN" || t.s === "MAINTENANCE";
          return (
            <span key={t.at} onPointerEnter={() => setHover(i)} className="flex h-full min-w-0 flex-1 items-end">
              <motion.span initial={{ height: "4%" }} animate={{ height: bad ? "100%" : `${Math.max(12, Math.min(100, ((t.ms ?? 0) / top) * 100))}%` }}
                className="w-full rounded-[1px] transition-opacity" style={{ opacity: hover === null || hover === i ? 1 : 0.45, background: t.s === "UP" ? `color-mix(in oklab, #8b6cff, #4f8dff ${((pad + i) / slots) * 100}%)` : STATUS[t.s]?.hex }} />
            </span>
          );
        })}
      </div>
      {h && <div className="pointer-events-none absolute -top-9 z-10 rounded-lg border border-line-2 bg-lift px-2 py-1 text-xs whitespace-nowrap shadow-xl" style={hover! + pad > slots / 2 ? { right: `${100 - ((pad + hover! + 1) / slots) * 100}%` } : { left: `${((pad + hover!) / slots) * 100}%` }}>
        {h.s === "DOWN" ? "Failed" : h.s === "MAINTENANCE" ? "Maintenance" : ms(h.ms)}, {dateTime(h.at).split(", ")[1]}</div>}
    </div>
  );
}

/** Every site's last 24 hours on one clock. A column of trouble means something they share broke. */
export function DayGrid({ rows, grid, gaps }: { rows: { id: string; name: string }[]; grid: Record<string, (GridCell | null)[]>; gaps: Gap[] }) {
  const [hover, setHover] = useState<[number, number] | null>(null);
  const now = useNow(60_000);
  const at = (slot: number) => new Date((now ?? 0) - (48 - slot) * 1_800_000);
  const asleep = (slot: number) => gaps.some((g) => +new Date(g.startedAt) < +at(slot + 1) && +new Date(g.endedAt) > +at(slot));
  const text = (c: GridCell | null, slot: number) => (!c ? (asleep(slot) ? "Stillup was off" : "No checks") : [c.failed ? `${c.failed} of ${c.n} checks failed` : `${c.n} check${c.n === 1 ? "" : "s"} passed`, c.ms !== null && `${ms(c.ms)} average`, c.maint > 0 && "maintenance"].filter(Boolean).join(", "));
  const colour = (c: GridCell, i: number) => c.failed >= c.n / 2 && c.failed > 0 ? STATUS.DOWN.hex : c.failed || c.slow > c.n / 2 ? STATUS.DEGRADED.hex : c.maint > c.n / 2 ? STATUS.MAINTENANCE.hex : `color-mix(in oklab, #8b6cff, #4f8dff ${(i / 47) * 100}%)`;
  const h = hover && { slot: hover[1], row: rows[hover[0]], c: grid[rows[hover[0]].id]?.[hover[1]] ?? null };
  return (
    <div onPointerLeave={() => setHover(null)}>
      <div className="grid gap-[5px]">
        {rows.map((r, y) => {
          const cells = grid[r.id] ?? Array<null>(48).fill(null), bad = cells.reduce((a, c) => a + (c?.failed ?? 0), 0);
          return (
            <Link key={r.id} href={`/monitors/${r.id}`} className="group grid grid-cols-[5.5rem_1fr] items-center gap-3 rounded-md sm:grid-cols-[9rem_1fr]" aria-label={`${r.name}: ${bad ? `${bad} failed checks` : "no failed checks"} in the last 24 hours`}>
              <span className="truncate text-sm text-dim transition-colors group-hover:text-ink">{r.name}</span>
              <span className="flex h-6 gap-[2px]" aria-hidden>{cells.map((c, x) => <span key={x} onPointerEnter={() => setHover([y, x])} className={cx("min-w-0 flex-1 rounded-[2px] transition-[opacity,transform] duration-150", hover && hover[1] !== x && "opacity-60", hover?.[0] === y && hover[1] === x && "scale-y-125")} style={c ? { background: colour(c, x) } : { background: asleep(x) ? "repeating-linear-gradient(135deg, rgb(242 176 74 / .45) 0 2px, transparent 2px 5px)" : "rgb(255 255 255 / .06)" }} />)}</span>
            </Link>
          );
        })}
      </div>
      <div className="mt-2.5 grid grid-cols-[5.5rem_1fr] gap-3 text-xs text-faint sm:grid-cols-[9rem_1fr]"><span className="truncate text-dim">{h?.row.name}</span>
        {h ? <span className="text-dim">{shortTime(at(h.slot))} to {shortTime(at(h.slot + 1))}: {text(h.c, h.slot)}</span> : <span className="flex justify-between"><span>24 hours ago</span><span className="max-sm:hidden">18</span><span>12</span><span className="max-sm:hidden">6</span><span>Now</span></span>}</div>
    </div>
  );
}

/** One bar per day for 90 days. */
export function DayStrip({ days, accent, count = 90 }: { days: Day[]; accent?: string; count?: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const by = new Map(days.map((d) => [d.day, d]));
  const today = Math.floor(Date.now() / 86_400_000);
  const list = Array.from({ length: count }, (_, i) => { const day = new Date((today - count + 1 + i) * 86_400_000).toISOString().slice(0, 10); return { day, d: by.get(day) }; });
  const describe = (d?: Day) => (!d || d.up + d.down + d.maint === 0 ? "No data" : [d.down > 0 ? `Down for ${duration(d.down)}` : "No downtime", d.maint > 0 && `${duration(d.maint)} of maintenance`].filter(Boolean).join(", "));
  const colour = (d?: Day) => {
    if (!d || d.up + d.down + d.maint === 0) return "rgb(255 255 255 / .09)";
    if (d.down > 0) return d.down / (d.up + d.down) > 0.01 ? STATUS.DOWN.hex : STATUS.DEGRADED.hex;
    return d.maint > d.up ? STATUS.MAINTENANCE.hex : (accent ?? STATUS.UP.hex);
  };
  const h = hover === null ? null : list[hover];
  return (
    <div onPointerLeave={() => setHover(null)} role="img" aria-label={`Daily uptime for ${count} days. ${days.filter((d) => d.down > 0).length} days had downtime.`}>
      <div className="flex h-9 gap-[2px]">
        {list.map((x, i) => <span key={x.day} onPointerEnter={() => setHover(i)} suppressHydrationWarning className={cx("min-w-0 flex-1 rounded-[2px] transition-transform", i < count - 45 && "max-sm:hidden", hover === i && "scale-y-115")} style={{ background: colour(x.d) }} />)}
      </div>
      <div className="mt-2 flex justify-between text-xs text-faint" suppressHydrationWarning>
        {h ? <span className="text-dim">{new Date(h.day).toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" })}: {describe(h.d)}</span> : <><span><span className="sm:hidden">45</span><span className="max-sm:hidden">{count}</span> days ago</span><span>Today</span></>}
      </div>
    </div>
  );
}
