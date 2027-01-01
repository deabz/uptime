"use client";
import { AnimatePresence, motion } from "motion/react";
import { CornerDownLeft, Search } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { useApi } from "@/lib/api";
import type { MonitorCard } from "@/lib/types";
import { cx, StatusMark } from "./ui";

/** Jump anywhere: Ctrl+K or ⌘K. */
export function CommandMenu({ open, onClose, pages }: { open: boolean; onClose: () => void; pages: readonly (readonly [string, string])[] }) {
  const router = useRouter(), ref = useRef<HTMLDialogElement>(null);
  const { data } = useApi<MonitorCard[]>(open ? "/monitors" : null);
  const [q, setQ] = useState(""), [at, setAt] = useState(0);
  useEffect(() => { if (open) { setQ(""); setAt(0); if (!ref.current?.open) ref.current?.showModal(); } }, [open]);
  const items = useMemo(() => {
    const s = q.trim().toLowerCase(), hit = (t: string) => t.toLowerCase().includes(s);
    return [
      ...(data ?? []).filter((m) => hit(`${m.name} ${m.target} ${m.tags.join(" ")}`)).slice(0, s ? 8 : 5).map((m) => ({ href: `/monitors/${m.id}`, text: m.name, sub: m.target, status: m.status as string | null })),
      ...[["/monitors/new", "Add a monitor"] as const, ...pages].filter(([, t]) => hit(t)).map(([href, text]) => ({ href, text, sub: "", status: null })),
    ];
  }, [data, q, pages]);
  const go = (i: number) => { const x = items[i]; if (x) { onClose(); router.push(x.href); } };
  return (
    <AnimatePresence>{open && (
      <motion.dialog ref={ref} key="k" aria-label="Go to" onCancel={(e) => { e.preventDefault(); onClose(); }} onClick={(e) => e.target === ref.current && onClose()} initial={{ opacity: 0, y: -12, scale: 0.98 }} animate={{ opacity: 1, y: 0, scale: 1 }} exit={{ opacity: 0, scale: 0.98, transition: { duration: 0.12 } }}
        className="mx-auto mt-[12dvh] w-[calc(100%-2rem)] max-w-xl overflow-hidden rounded-2xl border border-line-2 bg-slate text-ink shadow-2xl backdrop:bg-black/65 backdrop:backdrop-blur-[3px]">
        <div className="flex items-center gap-3 border-b border-line px-4"><Search className="size-4 text-faint" aria-hidden />
          <input autoFocus role="combobox" aria-expanded aria-controls="go-list" aria-activedescendant={items[at] ? `go-${at}` : undefined} aria-label="Search monitors and pages" placeholder="Search monitors and pages" value={q} onChange={(e) => { setQ(e.target.value); setAt(0); }} className="h-14 w-full bg-transparent outline-none placeholder:text-faint"
            onKeyDown={(e) => { if (e.key === "ArrowDown") { e.preventDefault(); setAt((i) => Math.min(items.length - 1, i + 1)); } else if (e.key === "ArrowUp") { e.preventDefault(); setAt((i) => Math.max(0, i - 1)); } else if (e.key === "Enter") { e.preventDefault(); go(at); } }} /></div>
        <ul id="go-list" role="listbox" className="max-h-[50dvh] overflow-y-auto p-2">{items.map((x, i) => (
          <li key={x.href} id={`go-${i}`} role="option" aria-selected={i === at} onPointerMove={() => setAt(i)} onClick={() => go(i)} className={cx("flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2.5 text-sm", i === at && "bg-white/10")}>{x.status && <StatusMark status={x.status} label={false} />}<span className="font-medium">{x.text}</span><span className="min-w-0 truncate text-faint">{x.sub}</span>{i === at && <CornerDownLeft className="ml-auto size-4 shrink-0 text-faint" aria-hidden />}</li>))}
          {!items.length && <li className="px-3 py-6 text-sm text-dim">Nothing matches &ldquo;{q}&rdquo;.</li>}</ul>
      </motion.dialog>)}</AnimatePresence>
  );
}
