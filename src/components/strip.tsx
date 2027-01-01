"use client";
import { motion } from "motion/react";
import { useState } from "react";
import { dateTime, duration, ms } from "@/lib/format";
import type { Day } from "@/lib/types";
import type { Tick } from "@/server/stats";
import { cx, STATUS } from "./ui";

/** One tick per check. Height is response time; a failed check is a full-height red bar. */
export function CheckStrip({ ticks, slots = 48, className }: { ticks: Tick[]; slots?: number; className?: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const shown = ticks.slice(-slots);
  const sorted = shown.filter((t) => t.ms !== null).map((t) => t.ms!).sort((a, b) => a - b);
  const top = (sorted[Math.floor(sorted.length * 0.95)] ?? 1) * 1.15; // one spike shouldn't flatten the rest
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
              <motion.span initial={{ height: "4%" }} animate={{ height: bad ? "100%" : `${Math.max(14, Math.min(100, ((t.ms ?? 0) / top) * 100))}%` }}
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
        {h ? <span className="text-dim">{new Date(h.day).toLocaleDateString("en-GB", { day: "numeric", month: "long" })}: {describe(h.d)}</span> : <><span><span className="sm:hidden">45</span><span className="max-sm:hidden">{count}</span> days ago</span><span>Today</span></>}
      </div>
    </div>
  );
}
