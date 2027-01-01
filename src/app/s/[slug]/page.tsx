import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cache } from "react";
import { AutoRefresh, LocalTime } from "@/components/status-client";
import { DayStrip } from "@/components/strip";
import { StatusMark } from "@/components/ui";
import { BRAND } from "@/lib/brand";
import { cx } from "@/lib/cx";
import { duration, percent } from "@/lib/format";
import { publicStatus } from "@/server/status";

export const dynamic = "force-dynamic";
/** A short shared cache keeps a popular page from hammering the database during an outage. */
const recent = new Map<string, { at: number; data: ReturnType<typeof publicStatus> }>();
const load = cache((slug: string) => {
  const hit = recent.get(slug);
  if (hit && Date.now() - hit.at < 15_000) return hit.data;
  if (recent.size > 500) recent.clear();
  // "Not found" isn't kept, so a page works the moment it's published.
  const data = publicStatus(slug).then((d) => { if (!d) recent.delete(slug); return d; }, (e) => { recent.delete(slug); throw e; });
  recent.set(slug, { at: Date.now(), data });
  return data;
});
type Props = { params: Promise<{ slug: string }> };
export async function generateMetadata({ params }: Props): Promise<Metadata> { const p = await load((await params).slug); return { title: { absolute: p?.title ?? "Not found" }, description: p?.description ?? undefined }; }

export default async function StatusPage({ params }: Props) {
  const p = await load((await params).slug);
  if (!p) notFound();
  const down = p.monitors.filter((m) => m.status === "DOWN").length, slow = p.monitors.some((m) => m.status === "DEGRADED"), maint = p.monitors.some((m) => m.status === "MAINTENANCE");
  const headline = !p.monitors.length ? "Nothing to show yet" : down === p.monitors.length ? "Everything is down" : down ? `${down} service${down === 1 ? " is" : "s are"} down` : maint ? "Planned maintenance under way" : slow ? "Running slower than usual" : p.monitors.every((m) => m.status === "PAUSED" || m.status === "PENDING") ? "Nothing is being checked right now" : "Everything is working";
  const groups = Map.groupBy(p.monitors, (m) => m.group ?? "");
  return (
    <div className="relative min-h-dvh"><AutoRefresh />
      <div className="absolute inset-x-0 top-0 h-72 opacity-25" style={{ background: `radial-gradient(60% 100% at 50% 0%, ${p.accent}, transparent)` }} aria-hidden />
      <div className="relative mx-auto max-w-3xl px-5 py-10">
        <header className="flex items-center justify-between gap-4">{/* eslint-disable-next-line @next/next/no-img-element */}<div className="flex min-w-0 items-center gap-3">{p.logoUrl && <img src={p.logoUrl} alt="" referrerPolicy="no-referrer" className="h-9 max-w-40 object-contain" />}<span className="title truncate text-lg">{p.title}</span></div>{p.websiteUrl && <a href={p.websiteUrl} rel="noopener nofollow" className="shrink-0 text-sm text-dim hover:text-ink">Visit website</a>}</header>
        <h1 className={cx("display mt-16 text-4xl sm:text-5xl", down ? "text-down" : "text-ink")}>{headline}</h1>{p.description && <p className="mt-3 max-w-[60ch] text-dim">{p.description}</p>}
        {p.maintenance.map((w) => <div key={w.id} className="mt-6 rounded-2xl border border-maint/35 bg-maint/10 p-5"><div className="font-semibold">{w.title}</div><div className="mt-1 text-sm text-dim"><LocalTime at={w.startsAt.toISOString()} /> to <LocalTime at={w.endsAt.toISOString()} />. Affects {w.names.join(", ")}.</div>{w.description && <p className="mt-2 text-sm">{w.description}</p>}</div>)}
        <div className="mt-10 grid gap-8">{[...groups].map(([g, list]) => <section key={g} className="min-w-0">{g && <h2 className="title mb-3 text-lg">{g}</h2>}<div className="divide-y divide-line rounded-2xl border border-line bg-coal/80">{list.map((m) => <div key={m.id} className="p-5"><div className="mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-1"><span className="min-w-0 font-semibold">{m.name}</span><span className="flex items-center gap-4"><span className="num text-sm text-dim">{percent(m.uptime90)}</span><StatusMark status={m.status} /></span></div><DayStrip days={m.days} /></div>)}</div></section>)}</div>
        <section className="mt-14"><h2 className="title mb-4 text-xl">Last 30 days</h2>{p.incidents.length ? <ul className="divide-y divide-line border-y border-line">{p.incidents.map((i) => <li key={i.id} className="py-5"><div className="flex flex-wrap justify-between gap-2"><span className="min-w-0 font-semibold">{i.name} {i.resolvedAt ? "was unavailable" : "is unavailable"}</span><span className={cx("text-sm font-semibold", i.resolvedAt ? "text-up" : "text-down")}>{i.resolvedAt ? `Resolved after ${duration((+i.resolvedAt - +i.startedAt) / 1000)}` : "Ongoing"}</span></div><div className="mt-1 text-sm text-faint"><LocalTime at={i.startedAt.toISOString()} /></div>{i.description && <p className="mt-3 text-sm whitespace-pre-wrap text-dim">{i.description}</p>}{i.resolution && <p className="mt-2 text-sm whitespace-pre-wrap text-dim">{i.resolution}</p>}</li>)}</ul> : <p className="text-dim">No incidents.</p>}</section>
        <footer className="mt-16 text-sm text-faint">Updates every minute. Monitored by <a href="/" className="hover:text-ink">{BRAND}</a>.</footer>
      </div>
    </div>
  );
}
