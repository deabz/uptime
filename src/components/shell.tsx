"use client";
import { AnimatePresence, motion } from "motion/react";
import { Activity, Bell, ChartNoAxesColumn, Code, Globe, LogOut, Menu, Settings, Siren, Wrench, X } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { act, call, useApi } from "@/lib/api";
import type { Account, Overview } from "@/lib/types";
import { Button, cx, Logo } from "./ui";

const nav = [
  ["/dashboard", "Monitors", Activity], ["/incidents", "Incidents", Siren], ["/analytics", "Analytics", ChartNoAxesColumn], ["/notifications", "Notifications", Bell],
  ["/maintenance", "Maintenance", Wrench], ["/status-pages", "Status pages", Globe], ["/developers", "Developers", Code], ["/settings", "Settings", Settings],
] as const;

export function Shell({ name, email, children }: { name: string; email: string; children: React.ReactNode }) {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  const { data: account } = useApi<Account>("/account");
  const { data: overview } = useApi<Overview>("/overview", 15_000);
  useEffect(() => setOpen(false), [path]);
  const active = (href: string) => path.startsWith(href) || (href === "/dashboard" && path.startsWith("/monitors"));
  const links = (id: string) => (
    <nav aria-label="Main" className="grid gap-0.5">
      {nav.map(([href, label, Icon]) => (
        <Link key={href} href={href} aria-current={active(href) ? "page" : undefined} className={cx("relative flex h-10 items-center gap-3 rounded-[10px] px-3 text-sm font-medium transition-colors", active(href) ? "text-ink" : "text-dim hover:text-ink")}>
          {active(href) && <motion.span layoutId={id} className="absolute inset-0 rounded-[10px] bg-white/[.08]" />}
          <Icon className={cx("relative size-[18px]", active(href) && "text-violet")} aria-hidden /><span className="relative">{label}</span>
          {href === "/incidents" && !!overview?.incidentsActive && <span className="num relative ml-auto rounded-md bg-down px-1.5 text-xs font-bold text-night" aria-label={`${overview.incidentsActive} active`}>{overview.incidentsActive}</span>}
        </Link>
      ))}
    </nav>
  );
  const who = (
    <div className="flex items-center gap-2 border-t border-line pt-4"><div className="min-w-0 flex-1 px-1"><div className="truncate text-sm font-semibold">{name}</div><div className="truncate text-xs text-faint">{email}</div></div>
      <button type="button" aria-label="Log out" title="Log out" className="rounded-lg p-2 text-dim hover:bg-white/5 hover:text-ink" onClick={async () => { await call("POST", "/auth/logout").catch(() => {}); location.href = "/"; }}><LogOut className="size-4" /></button></div>
  );
  return (
    <div className="min-h-dvh lg:grid lg:grid-cols-[232px_1fr]">
      <aside className="sticky top-0 hidden h-dvh flex-col gap-7 border-r border-line bg-coal/60 p-4 lg:flex"><div className="px-3 pt-2"><Logo href="/dashboard" /></div>{links("nav")}<div className="mt-auto">{who}</div></aside>
      <header className="sticky top-0 z-30 flex h-14 items-center justify-between border-b border-line bg-night/80 px-4 backdrop-blur-xl lg:hidden"><Logo href="/dashboard" /><button type="button" aria-label={open ? "Close menu" : "Open menu"} aria-expanded={open} onClick={() => setOpen(!open)} className="-mr-2 p-2">{open ? <X className="size-5" /> : <Menu className="size-5" />}</button></header>
      <AnimatePresence>{open && <motion.div initial={{ opacity: 0, y: -10 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -10 }} transition={{ duration: 0.16 }} className="fixed inset-x-0 top-14 bottom-0 z-20 flex flex-col justify-between overflow-y-auto bg-night p-4 lg:hidden">{links("nav-m")}{who}</motion.div>}</AnimatePresence>
      <div className="min-w-0">
        {account && !account.emailVerified && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-slow/25 bg-slow/10 px-5 py-2.5 text-sm lg:px-10">
            {account.server.email ? <><span>Confirm {account.email} to get alerts by email.</span><Button size="sm" onClick={() => act(() => call("POST", "/auth/resend-verification"), "Confirmation email sent")}>Send the link again</Button></>
              : <span>Email isn&rsquo;t set up on this server yet, so nothing can be sent by email. Add EMAIL_FROM and a provider to the server&rsquo;s settings.</span>}
          </div>
        )}
        <main className="mx-auto max-w-[1180px] px-5 py-8 lg:px-10 lg:py-10">{children}</main>
      </div>
    </div>
  );
}
