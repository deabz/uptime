"use client";
import { AnimatePresence, animate, motion, useReducedMotion } from "motion/react";
import { LoaderCircle, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useRef, useState, type ComponentProps, type ReactNode } from "react";
import { BRAND } from "@/lib/brand";
import { cx } from "@/lib/cx";

export { cx };

const buttonStyles = {
  primary: "bg-violet-deep text-white hover:bg-[#7455f5] shadow-[inset_0_1px_0_rgb(255_255_255/.22),0_8px_24px_-10px_rgb(100_67_238/.9)]",
  plain: "border border-line-2 bg-white/[.03] text-ink hover:bg-white/[.08]",
  ghost: "text-dim hover:text-ink hover:bg-white/[.06]",
  danger: "border border-down/40 text-down hover:bg-down/10",
};
const buttonBase = "inline-flex items-center justify-center gap-2 rounded-[10px] font-semibold whitespace-nowrap transition-[background-color,color,transform] active:scale-[.98] disabled:opacity-50 disabled:pointer-events-none";
const sizes = { sm: "h-8 px-3 text-[13px]", md: "h-10 px-4 text-sm", lg: "h-12 px-6 text-base" };
type Look = { look?: keyof typeof buttonStyles; size?: keyof typeof sizes };

export function Button({ look = "plain", size = "md", busy, className, children, ...p }: ComponentProps<"button"> & Look & { busy?: boolean }) {
  return <button type="button" {...p} disabled={p.disabled || busy} className={cx(buttonBase, buttonStyles[look], sizes[size], className)}>{busy && <LoaderCircle className="size-4 animate-spin" aria-hidden />}{children}</button>;
}
export function LinkButton({ look = "plain", size = "md", className, ...p }: ComponentProps<typeof Link> & Look) {
  return <Link {...p} className={cx(buttonBase, buttonStyles[look], sizes[size], className as string)} />;
}

const control = "w-full rounded-[10px] border border-line-2 bg-night/60 px-3 text-base text-ink sm:text-sm placeholder:text-faint transition-colors hover:border-white/25 focus:border-violet focus:outline-none focus:ring-2 focus:ring-violet/30";
export const Input = (p: ComponentProps<"input">) => <input {...p} className={cx(control, "h-10", p.className)} />;
export const Textarea = (p: ComponentProps<"textarea">) => <textarea {...p} className={cx(control, "min-h-24 py-2", p.className)} />;
export const Select = (p: ComponentProps<"select">) => <select {...p} className={cx(control, "h-10 [&>option]:bg-slate", p.className)} />;

/** Label, control, hint and error, wired together for screen readers. */
export function Field({ label, hint, error, children, className }: { label: string; hint?: ReactNode; error?: string | null; children: (p: { id: string; "aria-describedby"?: string; "aria-invalid"?: boolean }) => ReactNode; className?: string }) {
  const id = useId();
  const note = error || hint;
  return (
    <div className={cx("min-w-0", className)}>
      <label htmlFor={id} className="mb-1.5 block text-sm font-medium">{label}</label>
      {children({ id, "aria-describedby": note ? `${id}-n` : undefined, "aria-invalid": error ? true : undefined })}
      {note && <p id={`${id}-n`} role={error ? "alert" : undefined} className={cx("mt-1.5 text-[13px]", error ? "text-down" : "text-faint")}>{note}</p>}
    </div>
  );
}

export function Switch({ checked, onChange, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled} onClick={() => onChange(!checked)}
      className={cx("relative h-6 w-10 shrink-0 rounded-full transition-colors disabled:opacity-40", checked ? "bg-violet-deep" : "bg-white/15")}>
      <motion.span className="absolute top-1 left-1 size-4 rounded-full bg-white" initial={false} animate={{ x: checked ? 16 : 0 }} />
    </button>
  );
}
export const Toggle = ({ label, hint, ...p }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) => (
  <div className="flex items-center justify-between gap-4 py-2.5"><div><div className="text-sm font-medium">{label}</div>{hint && <div className="text-[13px] text-faint">{hint}</div>}</div><Switch label={label} {...p} /></div>
);

/** Native <dialog>: focus trapping, Escape and the inert background come from the browser. */
export function Dialog({ open, onClose, title, children, wide }: { open: boolean; onClose: () => void; title: string; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { if (open && !ref.current?.open) ref.current?.showModal(); }, [open]);
  return (
    <AnimatePresence>
      {open && (
        <motion.dialog ref={ref} key="d" onCancel={(e) => { e.preventDefault(); onClose(); }} onClick={(e) => e.target === ref.current && onClose()} aria-label={title}
          initial={{ opacity: 0, y: 18, scale: 0.97 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, y: 10, scale: 0.98, transition: { duration: 0.14 } }}
          className={cx("m-auto max-h-[88dvh] w-[calc(100%-2rem)] overflow-y-auto rounded-2xl border border-line-2 bg-slate text-ink shadow-2xl backdrop:bg-black/70 backdrop:backdrop-blur-[3px]", wide ? "max-w-2xl" : "max-w-md")}>
          <div className="p-5 sm:p-6">
            <div className="mb-4 flex items-start justify-between gap-4"><h2 className="title min-w-0 text-xl">{title}</h2><button type="button" onClick={onClose} aria-label="Close" className="-m-2 rounded-lg p-2 text-dim hover:text-ink"><X className="size-5" /></button></div>
            {children}
          </div>
        </motion.dialog>
      )}
    </AnimatePresence>
  );
}

export function Confirm({ open, onClose, title, children, action, onConfirm }: { open: boolean; onClose: () => void; title: string; children: ReactNode; action: string; onConfirm: () => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={open} onClose={onClose} title={title}>
      <div className="text-sm text-dim">{children}</div>
      <div className="mt-6 flex justify-end gap-2"><Button onClick={onClose}>Keep</Button><Button look="danger" busy={busy} onClick={async () => { setBusy(true); await onConfirm(); setBusy(false); onClose(); }}>{action}</Button></div>
    </Dialog>
  );
}

export const STATUS: Record<string, { label: string; text: string; bg: string; hex: string }> = {
  UP: { label: "Up", text: "text-up", bg: "bg-up", hex: "#35c98a" }, DOWN: { label: "Down", text: "text-down", bg: "bg-down", hex: "#ff5c6c" },
  DEGRADED: { label: "Slow", text: "text-slow", bg: "bg-slow", hex: "#f2b04a" }, PAUSED: { label: "Paused", text: "text-dim", bg: "bg-off", hex: "#5d5c68" },
  PENDING: { label: "Waiting", text: "text-dim", bg: "bg-off", hex: "#5d5c68" }, MAINTENANCE: { label: "Maintenance", text: "text-maint", bg: "bg-maint", hex: "#5aa7f5" },
};
export function StatusMark({ status, label = true, className }: { status: string; label?: boolean; className?: string }) {
  const s = STATUS[status] ?? STATUS.PENDING;
  const live = status === "UP" || status === "DOWN" || status === "DEGRADED";
  return (
    <span className={cx("inline-flex items-center gap-2 text-sm font-semibold", s.text, className)}>
      <span className="relative size-2.5 shrink-0">
        {live && label && <span className={cx("absolute inset-0 rounded-full", s.bg)} style={{ animation: `ping-soft ${status === "DOWN" ? 1.2 : 2.8}s ease-out infinite` }} />}
        <span className={cx("absolute inset-0 transition-colors duration-500", s.bg, status === "DOWN" ? "rounded-[3px]" : "rounded-full")} />
      </span>
      {label ? (
        <AnimatePresence mode="wait" initial={false}>
          <motion.span key={status} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.16 }}>{s.label}</motion.span>
        </AnimatePresence>
      ) : <span className="sr-only">{s.label}</span>}
    </span>
  );
}

/** Counts to a new value when it changes. */
export function Count({ value, format = (v) => String(Math.round(v)) }: { value: number; format?: (v: number) => string }) {
  const ref = useRef<HTMLSpanElement>(null), from = useRef(0), still = useReducedMotion();
  const fmt = useRef(format); fmt.current = format;
  useEffect(() => {
    if (still) { if (ref.current) ref.current.textContent = fmt.current(value); from.current = value; return; }
    const c = animate(from.current, value, { duration: 0.7, ease: [0.2, 0.8, 0.2, 1], onUpdate: (v) => { from.current = v; if (ref.current) ref.current.textContent = fmt.current(v); } });
    return () => c.stop();
  }, [value, still]);
  return <span ref={ref} className="num">{format(value)}</span>;
}

export const Panel = ({ title, aside, children, className }: { title?: string; aside?: ReactNode; children: ReactNode; className?: string }) => (
  <section className={cx("min-w-0 rounded-2xl border border-line bg-coal", className)}>
    {title && <div className="flex min-h-14 flex-wrap items-center justify-between gap-3 px-5 pt-4"><h2 className="title text-base">{title}</h2>{aside}</div>}
    <div className="p-5 pt-3 first:pt-5">{children}</div>
  </section>
);
export const PageHead = ({ title, children, sub }: { title: ReactNode; sub?: ReactNode; children?: ReactNode }) => (
  <header className="mb-7 flex flex-wrap items-end justify-between gap-4"><div className="min-w-0"><h1 className="display text-[clamp(1.6rem,3.4vw,2.3rem)]">{title}</h1>{sub && <div className="mt-2 max-w-[62ch] text-dim">{sub}</div>}</div><div className="flex flex-wrap gap-2">{children}</div></header>
);
export const Empty = ({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) => (
  <div className="flex flex-col items-start gap-2 py-4"><div className="font-semibold">{title}</div><div className="max-w-[56ch] text-sm text-dim">{children}</div>{action && <div className="mt-2">{action}</div>}</div>
);
export const Loading = ({ rows = 3, h = "h-20" }: { rows?: number; h?: string }) => <div className="grid gap-3" role="status" aria-label="Loading">{Array.from({ length: rows }, (_, i) => <div key={i} className={cx("skeleton", h)} />)}</div>;
export const Failed = ({ error }: { error: Error }) => <div role="alert" className="rounded-xl border border-down/30 bg-down/5 p-4 text-sm">{error.message}</div>;

export function Tabs<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: readonly (readonly [T, string])[]; label: string }) {
  const id = useId();
  return (
    <div role="radiogroup" aria-label={label} className="flex w-fit max-w-full overflow-x-auto rounded-[10px] border border-line bg-night/60 p-1">
      {options.map(([v, text]) => (
        <button key={v} type="button" role="radio" aria-checked={v === value} onClick={() => onChange(v)} className={cx("relative shrink-0 rounded-[7px] px-3 py-1 text-[13px] font-medium transition-colors", v === value ? "text-ink" : "text-dim hover:text-ink")}>
          {v === value && <motion.span layoutId={id} className="absolute inset-0 rounded-[7px] bg-white/12" />}<span className="relative">{text}</span>
        </button>
      ))}
    </div>
  );
}

export function Logo({ href = "/" }: { href?: string }) {
  const id = useId(); // unique per copy: a shared gradient id breaks when one copy is hidden
  return (
  <Link href={href} className="inline-flex items-center gap-2.5" aria-label={BRAND}>
    <svg viewBox="0 0 22 20" className="h-5 w-[22px]" aria-hidden><defs><linearGradient id={id} x1="0" x2="1"><stop stopColor="#8b6cff" /><stop offset="1" stopColor="#4f8dff" /></linearGradient></defs><g fill={`url(#${id})`}><rect y="8" width="3.4" height="12" rx="1.7" /><rect x="6.2" y="4" width="3.4" height="16" rx="1.7" /><rect x="12.4" y="10" width="3.4" height="10" rx="1.7" /><rect x="18.6" width="3.4" height="20" rx="1.7" /></g></svg>
    <span className="title text-lg">{BRAND}</span>
  </Link>
  );
}

export function useNow(every = 1000) {
  const [now, set] = useState<number | null>(null);
  useEffect(() => { set(Date.now()); const t = setInterval(() => set(Date.now()), every); return () => clearInterval(t); }, [every]);
  return now;
}
