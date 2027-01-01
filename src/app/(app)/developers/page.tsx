"use client";
import { Copy, Plus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { Button, Confirm, Dialog, Empty, Field, Input, LinkButton, Loading, PageHead, Panel, Select, useNow } from "@/components/ui";
import { act, call, reload, useApi } from "@/lib/api";
import { ago } from "@/lib/format";

type Key = { id: string; name: string; prefix: string; scope: string; lastUsedAt: string | null; createdAt: string };
export default function Developers() {
  const { data } = useApi<Key[]>("/keys");
  const [open, setOpen] = useState(false), [made, setMade] = useState<string | null>(null), [del, setDel] = useState<Key | null>(null);
  const now = useNow(10_000) ?? 0;
  return (
    <div className="max-w-3xl"><PageHead title="Developers" sub="Manage monitors from your own scripts."><LinkButton href="/docs">API docs</LinkButton><Button look="primary" onClick={() => setOpen(true)}><Plus className="size-4" />Create API key</Button></PageHead>
      <Panel title="API keys">{!data ? <Loading rows={2} h="h-12" /> : data.length ? <ul className="divide-y divide-line text-sm">{data.map((k) => <li key={k.id} className="flex flex-wrap items-center gap-x-5 gap-y-1 py-3"><span className="min-w-0 font-semibold">{k.name}</span><code className="text-faint">{k.prefix}…</code><span className="text-dim">{k.scope === "write" ? "Read and write" : "Read only"}</span><span className="ml-auto text-faint">{k.lastUsedAt ? `Used ${ago(k.lastUsedAt, now)}` : "Never used"}</span><Button size="sm" look="ghost" onClick={() => setDel(k)}>Revoke</Button></li>)}</ul> : <Empty title="No API keys">Keys can manage monitors, incidents, maintenance and status pages. They can&rsquo;t touch your account, channels or other keys.</Empty>}</Panel>
      <Panel title="Webhooks" className="mt-4"><p className="text-sm text-dim">To get a signed request when a site goes down or recovers, add a webhook under Notifications. The API docs show how to check the signature.</p><LinkButton size="sm" className="mt-3" href="/notifications">Add a webhook</LinkButton></Panel>
      <Dialog open={open} onClose={() => { setOpen(false); setMade(null); }} title={made ? "Copy your key now" : "Create API key"}>{made ? <div className="grid gap-4"><p className="text-sm text-dim">This is the only time it&rsquo;s shown. Keep it somewhere safe.</p><code className="rounded-xl bg-night p-3 text-sm break-all">{made}</code><Button look="primary" onClick={() => navigator.clipboard.writeText(made).then(() => toast.success("Key copied"), () => toast.error("Your browser blocked copying"))}><Copy className="size-4" />Copy key</Button></div> : <form className="grid gap-4" onSubmit={async (e) => { e.preventDefault(); try { setMade((await call<{ key: string }>("POST", "/keys", Object.fromEntries(new FormData(e.currentTarget)))).key); await reload("/keys"); } catch (x) { toast.error((x as Error).message); } }}><Field label="Name" hint="What will use it?">{(p) => <Input {...p} name="name" placeholder="Deploy script" required maxLength={60} autoFocus />}</Field><Field label="Access">{(p) => <Select {...p} name="scope"><option value="read">Read only</option><option value="write">Read and write</option></Select>}</Field><Button type="submit" look="primary">Create API key</Button></form>}</Dialog>
      <Confirm open={!!del} onClose={() => setDel(null)} title={`Revoke ${del?.name}?`} action="Revoke key" onConfirm={() => act(() => call("DELETE", `/keys/${del!.id}`), "Key revoked", "/keys")}>Anything using this key stops working straight away.</Confirm>
    </div>
  );
}
