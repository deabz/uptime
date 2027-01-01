"use client";
import { Plus } from "lucide-react";
import { useState } from "react";
import { PickMonitors } from "@/components/pick-monitors";
import { Button, Confirm, cx, Dialog, Empty, Field, Input, Loading, PageHead, Panel, Textarea, useNow } from "@/components/ui";
import { act, call, useApi, type ApiError, reload } from "@/lib/api";
import { dateTime, duration } from "@/lib/format";
import type { WindowView } from "@/lib/types";

const local = (d: Date) => new Date(+d - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
export default function Maintenance() {
  const { data } = useApi<WindowView[]>("/maintenance", 30_000);
  const [edit, setEdit] = useState<WindowView | "new" | null>(null), [stop, setStop] = useState<WindowView | null>(null);
  const now = useNow(10_000) ?? Date.now();
  const phase = (w: WindowView) => (+new Date(w.endsAt) <= now ? "past" : +new Date(w.startsAt) <= now ? "active" : "next");
  const sections = [["active", "Happening now"], ["next", "Coming up"], ["past", "Finished"]] as const;
  return (
    <>
      <PageHead title="Maintenance" sub="During a window, alerts stay quiet and the time isn't counted as downtime. Checks keep running."><Button look="primary" onClick={() => setEdit("new")}><Plus className="size-4" />Schedule maintenance</Button></PageHead>
      {!data ? <Loading /> : !data.length ? <Panel><Empty title="Nothing scheduled">Plan a window before you take a site offline, and you won&rsquo;t get alerts for it.</Empty></Panel> : sections.map(([p, title]) => { const list = data.filter((w) => phase(w) === p); return list.length ? <Panel key={p} title={title} className="mb-4"><ul className="divide-y divide-line">{list.map((w) => <li key={w.id} className="flex flex-wrap items-center gap-x-5 gap-y-2 py-3.5"><div className="min-w-0 flex-1 basis-60"><div className={cx("font-semibold", p === "active" && "text-maint")}>{w.title}</div><div className="num text-sm text-dim">{dateTime(w.startsAt)} to {dateTime(w.endsAt)}, {duration((+new Date(w.endsAt) - +new Date(w.startsAt)) / 1000)}</div>{w.description && <div className="mt-1 text-sm text-faint">{w.description}</div>}</div><span className="text-sm text-dim">{w.monitorIds.length} monitor{w.monitorIds.length === 1 ? "" : "s"}</span>{p !== "past" && <div className="flex gap-1"><Button size="sm" onClick={() => setEdit(w)}>Edit</Button><Button size="sm" look="ghost" onClick={() => setStop(w)}>{p === "active" ? "End now" : "Cancel"}</Button></div>}</li>)}</ul></Panel> : null; })}
      <Dialog open={!!edit} onClose={() => setEdit(null)} title={edit === "new" ? "Schedule maintenance" : "Edit maintenance"}>{edit && <Form key={edit === "new" ? "new" : edit.id} w={edit === "new" ? null : edit} onDone={() => setEdit(null)} />}</Dialog>
      <Confirm open={!!stop} onClose={() => setStop(null)} title={stop && phase(stop) === "active" ? "End maintenance now?" : "Cancel this window?"} action={stop && phase(stop) === "active" ? "End now" : "Cancel window"} onConfirm={() => act(() => call("DELETE", `/maintenance/${stop!.id}`), "Done", "/maintenance")}>{stop && phase(stop) === "active" ? "Alerts switch back on straight away." : "Alerts will work as normal at that time."}</Confirm>
    </>
  );
}
function Form({ w, onDone }: { w: WindowView | null; onDone: () => void }) {
  const [ids, setIds] = useState<string[]>(w?.monitorIds ?? []), [busy, setBusy] = useState(false), [error, setError] = useState<ApiError | null>(null);
  const err = (f: string) => (error?.field === f ? error.message : null), soon = new Date(Math.ceil(Date.now() / 900_000) * 900_000);
  return (
    <form className="grid gap-4" onSubmit={async (e) => {
      e.preventDefault(); setBusy(true); setError(null); const v = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
      try { await call(w ? "PUT" : "POST", w ? `/maintenance/${w.id}` : "/maintenance", { title: v.title, description: v.description, startsAt: new Date(v.startsAt).toISOString(), endsAt: new Date(v.endsAt).toISOString(), monitorIds: ids }); await reload("/maintenance"); onDone(); } catch (x) { setError(x as ApiError); }
      setBusy(false);
    }}>
      <Field label="Title" error={err("title")}>{(p) => <Input {...p} name="title" defaultValue={w?.title} placeholder="Database upgrade" required autoFocus />}</Field>
      <div className="grid gap-4 sm:grid-cols-2"><Field label="Starts" error={err("startsAt")}>{(p) => <Input {...p} name="startsAt" type="datetime-local" required defaultValue={local(w ? new Date(w.startsAt) : soon)} />}</Field><Field label="Ends" error={err("endsAt")}>{(p) => <Input {...p} name="endsAt" type="datetime-local" required defaultValue={local(w ? new Date(w.endsAt) : new Date(+soon + 3_600_000))} />}</Field></div>
      <PickMonitors legend="Affected monitors" value={ids} onChange={setIds} error={err("monitorIds")} />
      <Field label="Description" hint="Shown on your status pages.">{(p) => <Textarea {...p} name="description" defaultValue={w?.description ?? ""} />}</Field>
      {error && !error.field && <p role="alert" className="text-sm text-down">{error.message}</p>}<Button type="submit" look="primary" busy={busy}>{w ? "Save changes" : "Schedule maintenance"}</Button>
    </form>
  );
}
