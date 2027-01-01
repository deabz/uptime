"use client";
import { Copy, ExternalLink, Plus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { PickMonitors } from "@/components/pick-monitors";
import { Button, Confirm, Dialog, Empty, Field, Input, Loading, PageHead, Panel, Textarea, Toggle } from "@/components/ui";
import { act, call, reload, useApi, type ApiError } from "@/lib/api";
import type { PageView } from "@/lib/types";

export default function StatusPages() {
  const { data } = useApi<PageView[]>("/status-pages");
  const [edit, setEdit] = useState<PageView | "new" | null>(null), [del, setDel] = useState<PageView | null>(null);
  return (
    <>
      <PageHead title="Status pages" sub="A public page your visitors can check when something seems wrong."><Button look="primary" onClick={() => setEdit("new")}><Plus className="size-4" />Create status page</Button></PageHead>
      {!data ? <Loading /> : !data.length ? <Panel><Empty title="No status pages yet">Choose which monitors to show. Visitors see names and uptime, never the addresses behind them.</Empty></Panel> : <div className="grid gap-3 md:grid-cols-2">{data.map((p) => (
        <section key={p.id} className="overflow-hidden rounded-2xl border border-line bg-coal"><div className="h-1.5" style={{ background: p.accent }} /><div className="p-5"><h2 className="title text-lg">{p.title}</h2><div className="mt-1 truncate text-sm text-dim">/s/{p.slug}</div><div className="mt-1 text-sm text-faint">{p.monitorIds.length} monitor{p.monitorIds.length === 1 ? "" : "s"}{!p.published && ", not published"}</div>
          <div className="mt-4 flex flex-wrap gap-1.5">{p.published && <><a href={`/s/${p.slug}`} target="_blank" rel="noreferrer" className="inline-flex h-8 items-center gap-2 rounded-[10px] border border-line-2 px-3 text-[13px] font-semibold hover:bg-white/[.08]"><ExternalLink className="size-3.5" />Open</a><Button size="sm" onClick={() => navigator.clipboard.writeText(`${location.origin}/s/${p.slug}`).then(() => toast.success("Link copied"), () => toast.error("Your browser blocked copying"))}><Copy className="size-3.5" />Copy link</Button></>}<Button size="sm" onClick={() => setEdit(p)}>Edit</Button><Button size="sm" look="ghost" onClick={() => setDel(p)}>Delete</Button></div></div></section>))}</div>}
      <Dialog open={!!edit} onClose={() => setEdit(null)} title={edit === "new" ? "Create status page" : "Edit status page"}>{edit && <Form key={edit === "new" ? "new" : edit.id} p={edit === "new" ? null : edit} onDone={() => setEdit(null)} />}</Dialog>
      <Confirm open={!!del} onClose={() => setDel(null)} title={`Delete ${del?.title}?`} action="Delete page" onConfirm={() => act(() => call("DELETE", `/status-pages/${del!.id}`), "Status page deleted", "/status-pages")}>Anyone with the link will see &ldquo;not found&rdquo;. Your monitors aren&rsquo;t affected.</Confirm>
    </>
  );
}
function Form({ p: page, onDone }: { p: PageView | null; onDone: () => void }) {
  const [ids, setIds] = useState<string[]>(page?.monitorIds ?? []), [published, setPublished] = useState(page?.published ?? true), [title, setTitle] = useState(page?.title ?? ""), [slug, setSlug] = useState(page?.slug ?? ""), [own, setOwn] = useState(!!page);
  const [busy, setBusy] = useState(false), [error, setError] = useState<ApiError | null>(null);
  const err = (f: string) => (error?.field === f ? error.message : null), auto = own ? slug : title.toLowerCase().replace(/[^a-z\d]+/g, "-").replace(/^-|-$/g, "").slice(0, 50);
  return (
    <form className="grid gap-4" onSubmit={async (e) => {
      e.preventDefault(); setBusy(true); setError(null);
      try { await call(page ? "PUT" : "POST", page ? `/status-pages/${page.id}` : "/status-pages", { ...Object.fromEntries(new FormData(e.currentTarget)), slug: auto, published, monitorIds: ids }); await reload("/status-pages"); toast.success(page ? "Status page saved" : "Status page created"); onDone(); } catch (x) { setError(x as ApiError); }
      setBusy(false);
    }}>
      <Field label="Title" error={err("title")}>{(p) => <Input {...p} name="title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Acme status" required autoFocus />}</Field>
      <Field label="Address" hint={`Visitors open /s/${auto || "your-page"}`} error={err("slug")}>{(p) => <Input {...p} value={auto} onChange={(e) => { setOwn(true); setSlug(e.target.value); }} required spellCheck={false} />}</Field>
      <PickMonitors legend="Monitors to show" value={ids} onChange={setIds} />
      <Field label="Description">{(p) => <Textarea {...p} name="description" defaultValue={page?.description ?? ""} maxLength={500} />}</Field>
      <div className="grid grid-cols-[5rem_1fr] gap-4"><Field label="Colour">{(p) => <input {...p} name="accent" type="color" defaultValue={page?.accent ?? "#8b6cff"} className="h-10 w-full cursor-pointer rounded-[10px] border border-line-2 bg-night p-1" />}</Field><Field label="Logo address" error={err("logoUrl")}>{(p) => <Input {...p} name="logoUrl" type="url" placeholder="https://" defaultValue={page?.logoUrl ?? ""} />}</Field></div>
      <Field label="Website link" error={err("websiteUrl")}>{(p) => <Input {...p} name="websiteUrl" type="url" placeholder="https://" defaultValue={page?.websiteUrl ?? ""} />}</Field>
      <Toggle label="Published" hint="Anyone with the link can see it." checked={published} onChange={setPublished} />
      {error && !["title", "slug", "logoUrl", "websiteUrl"].includes(error.field ?? "") && <p role="alert" className="text-sm text-down">{error.message}</p>}<Button type="submit" look="primary" busy={busy}>{page ? "Save changes" : "Create status page"}</Button>
    </form>
  );
}
