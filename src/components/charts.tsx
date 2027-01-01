"use client";
import { Area, AreaChart, Bar, BarChart, CartesianGrid, ReferenceArea, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { ms as fms, percent, shortDate, shortDay, shortTime } from "@/lib/format";

const axis = { stroke: "transparent", tick: { fill: "#85838f", fontSize: 12 }, tickLine: false };
const Box = ({ children }: { children: React.ReactNode }) => <div className="rounded-lg border border-line-2 bg-lift px-3 py-2 text-[13px] shadow-xl">{children}</div>;
type Span = { from: string; to: string | null };

/** Response time with outages shaded red and planned maintenance blue. */
export function ResponseChart({ points, outages, maintenance, days, height = 280 }: { points: { at: string; avg: number | null; min: number | null; max: number | null; failures: number }[]; outages: Span[]; maintenance: Span[]; days: number; height?: number }) {
  const now = Date.now(), start = now - days * 86_400_000;
  const data = points.map((p) => ({ ...p, t: +new Date(p.at) }));
  const from = Math.max(start, Math.min(data[0]?.t ?? start, ...outages.map((o) => +new Date(o.from))));
  const clip = (s: Span) => ({ x1: Math.max(from, +new Date(s.from)), x2: Math.min(now, s.to ? +new Date(s.to) : now) });
  const visible = (s: Span) => { const c = clip(s); return c.x2 > c.x1; };
  const label = (t: number) => (now - from <= 2 * 86_400_000 ? shortTime(new Date(t)) : shortDate(new Date(t)));
  // A very short outage still deserves a visible mark.
  const min = (now - from) / 250;
  return (
    <ResponsiveContainer width="100%" height={height}>
      <AreaChart data={data} margin={{ top: 8, right: 4, left: -8, bottom: 0 }}>
        <defs><linearGradient id="resp" x1="0" x2="0" y1="0" y2="1"><stop stopColor="#8b6cff" stopOpacity={0.38} /><stop offset="1" stopColor="#8b6cff" stopOpacity={0} /></linearGradient></defs>
        <CartesianGrid vertical={false} stroke="rgb(255 255 255 / .06)" />
        {maintenance.filter(visible).map((s) => <ReferenceArea key={s.from} {...clip(s)} fill="#5aa7f5" fillOpacity={0.16} ifOverflow="hidden" />)}
        {outages.filter(visible).map((s) => { const c = clip(s); return <ReferenceArea key={s.from} x1={c.x1} x2={Math.min(now, Math.max(c.x2, c.x1 + min))} fill="#ff5c6c" fillOpacity={0.3} ifOverflow="hidden" />; })}
        <XAxis dataKey="t" type="number" scale="time" domain={[from, now]} tickFormatter={label} minTickGap={48} {...axis} />
        <YAxis tickFormatter={(v) => fms(v)} width={68} {...axis} />
        <Tooltip cursor={{ stroke: "rgb(255 255 255 / .3)" }} content={({ active, payload }) => {
          const p = payload?.[0]?.payload as (typeof data)[number] | undefined;
          if (!active || !p) return null;
          return <Box><div className="text-dim">{shortDate(p.at)}, {shortTime(p.at)}</div><div className="font-semibold">{p.avg === null ? "No response" : `${fms(p.avg)} average`}</div>{p.avg !== null && p.min !== p.max && <div className="text-dim">{fms(p.min)} to {fms(p.max)}</div>}{p.failures > 0 && <div className="text-down">{p.failures} failed</div>}</Box>;
        }} />
        <Area dataKey="avg" type="monotone" stroke="#8b6cff" strokeWidth={2} fill="url(#resp)" connectNulls={false} dot={data.length < 3 ? { r: 4, fill: "#8b6cff" } : false} activeDot={{ r: 5, stroke: "#0e0e11", strokeWidth: 2 }} animationDuration={600} />
      </AreaChart>
    </ResponsiveContainer>
  );
}

export function DowntimeBars({ data, height = 220 }: { data: { at: string; downSeconds: number; uptime: number | null }[]; height?: number }) {
  const rows = data.map((d) => ({ ...d, minutes: d.downSeconds / 60 }));
  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart data={rows} margin={{ top: 8, right: 4, left: -16, bottom: 0 }}>
        <CartesianGrid vertical={false} stroke="rgb(255 255 255 / .06)" />
        <XAxis dataKey="at" tickFormatter={(v) => shortDay(v)} minTickGap={40} {...axis} />
        <YAxis tickFormatter={(v) => `${+Number(v).toFixed(1)}m`} width={60} {...axis} />
        <Tooltip cursor={{ fill: "rgb(255 255 255 / .05)" }} content={({ active, payload }) => {
          const p = payload?.[0]?.payload as (typeof rows)[number] | undefined;
          return active && p ? <Box><div className="text-dim">From {shortDay(p.at)}</div><div className="font-semibold">{p.minutes < 1 ? Math.round(p.downSeconds) + " seconds" : p.minutes.toFixed(1) + " minutes"} down</div><div className="text-dim">{percent(p.uptime)} uptime</div></Box> : null;
        }} />
        <Bar dataKey="minutes" fill="#ff5c6c" radius={[4, 4, 0, 0]} maxBarSize={22} animationDuration={600} />
      </BarChart>
    </ResponsiveContainer>
  );
}
export function TrendLine({ data, height = 220 }: { data: { at: string; avg: number | null }[]; height?: number }) {
  return (
    <ResponsiveContainer width="100%" height={height}>
      <AreaChart data={data} margin={{ top: 8, right: 4, left: -8, bottom: 0 }}>
        <defs><linearGradient id="trend" x1="0" x2="0" y1="0" y2="1"><stop stopColor="#4f8dff" stopOpacity={0.35} /><stop offset="1" stopColor="#4f8dff" stopOpacity={0} /></linearGradient></defs>
        <CartesianGrid vertical={false} stroke="rgb(255 255 255 / .06)" />
        <XAxis dataKey="at" tickFormatter={(v) => shortDay(v)} minTickGap={40} {...axis} /><YAxis tickFormatter={(v) => fms(v)} width={68} {...axis} />
        <Tooltip cursor={{ stroke: "rgb(255 255 255 / .3)" }} content={({ active, payload, label }) => active && payload?.length ? <Box><div className="text-dim">From {shortDay(String(label))}</div><div className="font-semibold">{fms(Number(payload[0].value))} average</div></Box> : null} />
        <Area dataKey="avg" type="monotone" stroke="#4f8dff" strokeWidth={2} fill="url(#trend)" dot={data.length < 3 ? { r: 4, fill: "#4f8dff" } : false} animationDuration={600} />
      </AreaChart>
    </ResponsiveContainer>
  );
}
