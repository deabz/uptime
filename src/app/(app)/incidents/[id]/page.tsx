"use client";
import Link from "next/link";
import { use, useEffect, useState } from "react";
import { DeliveryRow } from "@/components/dashboard";
import { Button, cx, Failed, Field, LinkButton, Loading, PageHead, Panel, StatusMark, Textarea, useNow } from "@/components/ui";
import { act, call, useApi } from "@/lib/api";
import { dateTime, duration, ms } from "@/lib/format";
import type { IncidentDetail } from "@/lib/types";

const dot: Record<string, string> = { detected: "bg-slow", confirmed: "bg-down", alert: "bg-violet", note: "bg-dim", recovered: "bg-up", closed: "bg-off" };
export default function Incident({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { data: i, error } = useApi<IncidentDetail>(`/incidents/${id}`, 10_000);
  const now = useNow() ?? 0;
  const [note, setNote] = useState(""), [text, setText] = useState({ description: "", resolution: "" }), [busy, setBusy] = useState(false);
  useEffect(() => { if (i) setText({ description: i.description ?? "", resolution: i.resolution ?? "" }); }, [i?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  if (error && !i) return <Failed error={error} />;
  if (!i) return <Loading rows={3} h="h-40" />;
  const facts: [string, React.ReactNode][] = [["Started", dateTime(i.startedAt)], ["Confirmed", dateTime(i.confirmedAt)], ["Recovered", i.resolvedAt ? dateTime(i.resolvedAt) : "Not yet"], ["Cause", i.reason], ["HTTP status", i.httpStatus ?? "None received"], ["Response time", i.responseMs ? ms(i.responseMs) : "No response"]];
  return (
    <>
      <PageHead title={`${i.monitorName} ${i.resolvedAt ? "was down" : "is down"}`} sub={<span className="break-all">{i.target}</span>}><LinkButton href={`/monitors/${i.monitorId}`}>View monitor</LinkButton></PageHead>
      <div className={cx("mb-4 flex flex-wrap items-baseline gap-x-5 gap-y-1 rounded-2xl border px-5 py-4", i.resolvedAt ? "border-line bg-coal" : "border-down/45 bg-down/10")}><span className="display num text-3xl">{duration((+new Date(i.resolvedAt ?? now) - +new Date(i.startedAt)) / 1000)}</span><span className="text-dim">{i.resolvedAt ? "total downtime" : "and counting"}</span><span className="ml-auto self-center">{i.resolvedAt ? <span className="text-sm font-semibold text-up">Resolved</span> : <StatusMark status="DOWN" />}</span></div>
      <div className="grid items-start gap-4 lg:grid-cols-[1.35fr_1fr]">
        <Panel title="Timeline">
          <ol>{i.events.map((e, n) => <li key={e.id} className="relative flex gap-4 pb-5">{n < i.events.length - 1 && <span className="absolute top-4 bottom-0 left-[4.5px] w-px bg-line-2" aria-hidden />}<span className={cx("relative mt-1.5 size-2.5 shrink-0 rounded-full", dot[e.kind])} aria-hidden /><div className="min-w-0 text-sm"><div className="break-words whitespace-pre-wrap">{e.kind === "note" && <span className="font-semibold">Note: </span>}{e.message}</div><div className="num text-[13px] text-faint">{dateTime(e.at)}</div></div></li>)}</ol>
          <form className="border-t border-line pt-4" onSubmit={async (e) => { e.preventDefault(); if (await act(() => call("POST", `/incidents/${id}/notes`, { message: note }), "Note added", "/incidents")) setNote(""); }}>
            <Field label="Add a note" hint="Only you can see notes.">{(p) => <Textarea {...p} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Restarted the web server" maxLength={5000} />}</Field><Button type="submit" className="mt-3" disabled={!note.trim()}>Add note</Button></form>
        </Panel>
        <div className="grid gap-4">
          <Panel title="Details"><dl className="divide-y divide-line text-sm">{facts.map(([k, v]) => <div key={k} className="flex justify-between gap-6 py-2.5"><dt className="shrink-0 text-faint">{k}</dt><dd className="min-w-0 text-right break-words">{v}</dd></div>)}</dl></Panel>
          <Panel title="For your status page"><form className="grid gap-4" onSubmit={async (e) => { e.preventDefault(); setBusy(true); await act(() => call("PATCH", `/incidents/${id}`, { description: text.description || null, resolution: text.resolution || null }), "Incident saved", "/incidents"); setBusy(false); }}>
            <Field label="What happened" hint="Shown publicly if this monitor is on a status page.">{(p) => <Textarea {...p} value={text.description} onChange={(e) => setText({ ...text, description: e.target.value })} />}</Field><Field label="How it was fixed" hint="Also shown publicly.">{(p) => <Textarea {...p} value={text.resolution} onChange={(e) => setText({ ...text, resolution: e.target.value })} />}</Field><Button type="submit" busy={busy}>Save incident</Button></form></Panel>
          <Panel title="Alerts sent">{i.deliveries.length ? <ul className="divide-y divide-line text-sm">{i.deliveries.map((d) => <DeliveryRow key={d.id} d={d} now={now} retry />)}</ul> : <p className="text-sm text-dim">None. <Link href="/notifications" className="font-semibold text-ink underline underline-offset-4">Set up a channel</Link> to hear about the next one.</p>}</Panel>
        </div>
      </div>
    </>
  );
}
