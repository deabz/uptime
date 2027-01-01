"use client";
import { useApi } from "@/lib/api";
import type { MonitorCard } from "@/lib/types";

export function PickMonitors({ value, onChange, error, legend }: { value: string[]; onChange: (v: string[]) => void; error?: string | null; legend: string }) {
  const { data } = useApi<MonitorCard[]>("/monitors");
  const all = !!data?.length && value.length === data.length;
  return (
    <fieldset className="min-w-0"><legend className="mb-1.5 flex w-full justify-between text-sm font-medium">{legend}{!!data?.length && <button type="button" className="text-dim hover:text-ink" onClick={() => onChange(all ? [] : data.map((m) => m.id))}>{all ? "Clear" : "Select all"}</button>}</legend>
      <div className="max-h-52 overflow-y-auto rounded-[10px] border border-line-2 p-1">{data?.map((m) => <label key={m.id} className="flex cursor-pointer items-center gap-3 rounded-lg px-2.5 py-2 text-sm hover:bg-white/5"><input type="checkbox" className="accent-violet" checked={value.includes(m.id)} onChange={() => onChange(value.includes(m.id) ? value.filter((x) => x !== m.id) : [...value, m.id])} /><span className="truncate">{m.name}</span></label>)}{data && !data.length && <p className="p-2.5 text-sm text-dim">You have no monitors yet.</p>}</div>
      {error && <p role="alert" className="mt-1.5 text-[13px] text-down">{error}</p>}</fieldset>
  );
}
