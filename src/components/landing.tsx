"use client";
import { AnimatePresence, motion, useInView, useReducedMotion } from "motion/react";
import { Mail, MessageSquare, Plus } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { BRAND } from "@/lib/brand";
import { CheckStrip, DayStrip } from "./strip";
import { cx, StatusMark } from "./ui";

const SLOTS = 288; // 24 hours × 12 checks an hour
const DOWN = [110, 113] as const; // 03:10 to 03:20, starting the strip at 18:00
const noise = (i: number) => { const x = Math.sin(i * 127.1 + 11.7) * 43758.5453; return x - Math.floor(x); };
const clock = (slot: number) => { const m = (18 * 60 + slot * 5) % 1440; return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`; };
const isDown = (i: number) => i >= DOWN[0] && i < DOWN[1];

/** A whole day of five-minute checks, played back. The outage at ten past three is the story. */
export function NightStrip() {
  const still = useReducedMotion(), ref = useRef<HTMLDivElement>(null), inView = useInView(ref);
  const [head, setHead] = useState(0);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => { if (still) setHead(SLOTS); }, [still]);
  useEffect(() => {
    if (still || !inView || hover !== null) return;
    const t = setInterval(() => setHead((h) => (h >= SLOTS + 60 ? 0 : h + 1)), head >= DOWN[0] - 2 && head <= DOWN[1] + 8 ? 260 : 45);
    return () => clearInterval(t);
  }, [still, inView, hover, head >= DOWN[0] - 2 && head <= DOWN[1] + 8]); // eslint-disable-line react-hooks/exhaustive-deps
  const bars = useMemo(() => Array.from({ length: SLOTS }, (_, i) => ({ h: isDown(i) ? 100 : 24 + noise(i) * 24 + Math.sin(i / 23) * 9 + (noise(i * 3) > 0.96 ? 26 : 0) })), []);
  const at = Math.min(head, SLOTS - 1), shown = hover ?? at;
  const left = (n: number) => `${(n / SLOTS) * 100}%`;
  return (
    <div ref={ref} className="relative pt-32 sm:pt-28">
      <div className="absolute inset-x-0 top-0 h-28" aria-hidden>
        <AnimatePresence>
          {head >= DOWN[0] + 1 && (
            <Bubble key="down" x="38.2%" tone="down" time="03:10">ALERT: Your website shop.example is DOWN. HTTP 503 detected.</Bubble>
          )}
          {head >= DOWN[1] + 1 && (
            <Bubble key="up" x="64%" tone="up" time="03:25">RECOVERED: shop.example is back ONLINE. Total downtime: 15 minutes.</Bubble>
          )}
        </AnimatePresence>
      </div>
      <div className="relative h-36 sm:h-48" role="img" aria-label="An example day: 288 checks, one every five minutes. Three fail at ten past three in the morning, then the site recovers."
        onPointerMove={(e) => { const r = e.currentTarget.getBoundingClientRect(); setHover(Math.max(0, Math.min(SLOTS - 1, Math.floor(((e.clientX - r.left) / r.width) * SLOTS)))); }} onPointerLeave={() => setHover(null)}>
        <div className="flex h-full items-end gap-px sm:gap-[2px]">
          {bars.map((b, i) => (
            <span key={i} className={cx("min-w-0 flex-1 rounded-t-[1px] transition-[opacity,transform] duration-500 origin-bottom", i % 3 !== 0 && !isDown(i) && "max-sm:hidden")}
              style={{ height: `${b.h}%`, opacity: i <= head ? 1 : 0.13, transform: i <= head ? "none" : "scaleY(.45)", background: isDown(i) && i <= head ? "#ff5c6c" : `color-mix(in oklab, #8b6cff ${100 - (i / SLOTS) * 100}%, #5fb0ff)` }} />
          ))}
        </div>
        <div className="pointer-events-none absolute inset-y-0 w-px bg-white/70" style={{ left: left(shown) }} />
      </div>
      <div className="relative mt-3 h-5 text-xs text-faint num">
        {[0, 72, 144, 216].map((s) => <span key={s} className="absolute" style={{ left: left(s), opacity: Math.abs(shown - s) < 42 ? 0 : 1 }}>{clock(s)}</span>)}
        <span className="absolute -translate-x-1/2 rounded-md bg-white/10 px-1.5 font-semibold text-ink" style={{ left: `clamp(24px, ${left(shown)}, calc(100% - 24px))` }}>{clock(shown)}</span>
      </div>
    </div>
  );
}
const Bubble = ({ x, tone, time, children }: { x: string; tone: "up" | "down"; time: string; children: string }) => (
  <motion.div initial={{ opacity: 0, y: 24, scale: 0.9 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, transition: { duration: 0.2 } }}
    className={cx("glass absolute bottom-3 w-[min(270px,46vw)] rounded-2xl rounded-bl-md p-3 text-xs sm:text-[13px]", tone === "down" ? "max-lg:!left-0" : "max-lg:!left-auto max-lg:right-0")} style={{ left: x }}>
    <div className="mb-1 flex items-center justify-between text-faint"><span className="flex items-center gap-1.5"><MessageSquare className="size-3" />{BRAND}</span><span className="num">{time}</span></div>
    <span className={tone === "down" ? "text-[#ffb3ba]" : "text-[#a5ecca]"}>{children}</span>
  </motion.div>
);

const sample = (seed: number, base: number, bad: number[] = []) => Array.from({ length: 48 }, (_, i) => ({ at: new Date(1_767_225_600_000 + i * 300_000).toISOString(), s: bad.includes(i) ? "DOWN" : "UP", ms: bad.includes(i) ? null : base * (0.7 + noise(seed + i) * 0.7) }));

/** The dashboard's own components with made-up data. One site fails and recovers on a loop. */
export function DashboardPreview() {
  const ref = useRef<HTMLDivElement>(null), inView = useInView(ref), still = useReducedMotion();
  const [down, setDown] = useState(false);
  useEffect(() => { if (!inView || still) return; const t = setInterval(() => setDown((d) => !d), 3800); return () => clearInterval(t); }, [inView, still]);
  const sites = [
    { name: "Shop", url: "shop.example", base: 210, bad: down ? [45, 46, 47] : [45, 46] }, { name: "Checkout API", url: "api.shop.example/health", base: 88, bad: [] },
    { name: "Blog", url: "blog.example", base: 340, bad: [12] }, { name: "Docs", url: "docs.example", base: 130, bad: [] },
  ];
  return (
    <div ref={ref} className="overflow-hidden rounded-2xl border border-line-2 bg-coal shadow-[0_40px_120px_-40px_rgb(100_67_238/.55)]">
      <div className="flex flex-wrap items-baseline justify-between gap-x-8 gap-y-2 border-b border-line px-5 py-5 sm:px-7">
        <AnimatePresence mode="wait"><motion.div key={String(down)} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.2 }} className="display text-2xl sm:text-3xl">{down ? "1 of 4 sites is down" : "All 4 sites are up"}</motion.div></AnimatePresence>
        <div className="text-sm text-dim">Sample data</div>
      </div>
      <div className="grid sm:grid-cols-2">
        {sites.map((s, i) => (
          <div key={s.name} className="border-line p-5 not-last:border-b sm:px-7 sm:[&:nth-child(3)]:border-b-0 sm:odd:border-r">
            <div className="mb-4 flex items-start justify-between gap-3"><div className="min-w-0"><div className="font-semibold">{s.name}</div><div className="truncate text-sm text-faint">{s.url}</div></div><StatusMark status={i === 0 && down ? "DOWN" : "UP"} /></div>
            <CheckStrip ticks={sample(i * 50, s.base, s.bad)} />
          </div>
        ))}
      </div>
    </div>
  );
}

export function EmailSample() {
  return (
    <div className="rounded-2xl border border-line bg-coal">
      <div className="h-1 rounded-t-2xl bg-down" />
      <div className="p-5 sm:p-6">
        <div className="flex items-center gap-2 text-sm text-dim"><Mail className="size-4" />Down: Shop (HTTP 503)</div>
        <div className="title mt-3 text-xl">Shop is down</div>
        <dl className="mt-4 text-sm">{[["Address", "https://shop.example/"], ["Down since", "3 Mar, 03:10"], ["HTTP status", "503"], ["Reason", "HTTP 503 received, expected 200-299"]].map(([k, v]) => <div key={k} className="flex gap-4 border-t border-line py-2.5"><dt className="w-28 shrink-0 text-faint">{k}</dt><dd className="min-w-0 break-words">{v}</dd></div>)}</dl>
      </div>
    </div>
  );
}
export function UptimeSample() {
  const [days, set] = useState<{ day: string; up: number; down: number; maint: number }[]>([]);
  useEffect(() => set(Array.from({ length: 90 }, (_, i) => ({ day: new Date(Date.now() - (89 - i) * 86_400_000).toISOString().slice(0, 10), up: 86_000, down: i === 31 ? 2700 : i === 66 ? 240 : 0, maint: i === 50 ? 90_000 : 0 }))), []);
  return <DayStrip days={days} accent="#8b6cff" />;
}

export function Faq({ items }: { items: [string, string][] }) {
  const [open, setOpen] = useState<number | null>(0);
  return (
    <div className="divide-y divide-line border-y border-line">
      {items.map(([q, a], i) => (
        <div key={q}>
          <h3><button type="button" aria-expanded={open === i} onClick={() => setOpen(open === i ? null : i)} className="flex w-full items-center justify-between gap-4 py-5 text-left text-lg font-semibold">{q}<motion.span animate={{ rotate: open === i ? 45 : 0 }}><Plus className="size-5 text-dim" /></motion.span></button></h3>
          <AnimatePresence initial={false}>{open === i && <motion.div initial={{ height: 0, opacity: 0 }} animate={{ height: "auto", opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ duration: 0.25 }} className="overflow-hidden"><p className="max-w-[68ch] pb-6 text-dim">{a}</p></motion.div>}</AnimatePresence>
        </div>
      ))}
    </div>
  );
}
