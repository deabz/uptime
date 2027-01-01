"use client";
import { useState } from "react";
import { Button, Dialog, Field, Input, Loading, PageHead, Panel, Select } from "@/components/ui";
import { act, call, useApi, type ApiError } from "@/lib/api";
import type { Account } from "@/lib/types";

export default function Settings() {
  const { data: a } = useApi<Account>("/account");
  const [del, setDel] = useState(false), [error, setError] = useState<ApiError | null>(null), [busy, setBusy] = useState("");
  const zones = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  if (!a) return <Loading />;
  const submit = (k: string, fn: (v: Record<string, string>) => Promise<unknown>, done: string) => async (e: React.FormEvent<HTMLFormElement>) => { e.preventDefault(); const form = e.currentTarget; setBusy(k); if (await act(() => fn(Object.fromEntries(new FormData(form)) as Record<string, string>), done, "/account") && k === "pw") form.reset(); setBusy(""); };
  return (
    <div className="max-w-2xl"><PageHead title="Settings" />
      <div className="grid gap-4">
        <Panel title="Your details"><form className="grid gap-4" onSubmit={submit("me", (v) => call("PATCH", "/account", v), "Details saved")}><Field label="Name">{(p) => <Input {...p} name="name" defaultValue={a.name} required maxLength={80} />}</Field><Field label="Email" hint={a.emailVerified ? "Confirmed." : "Not confirmed yet."}>{(p) => <Input {...p} value={a.email} disabled className="opacity-60" />}</Field><Field label="Time zone" hint="Used for the times in your alerts.">{(p) => <Select {...p} name="timezone" defaultValue={a.timezone}>{!zones.includes(a.timezone) && <option>{a.timezone}</option>}{zones.map((z) => <option key={z}>{z}</option>)}</Select>}</Field><Button type="submit" className="justify-self-start" busy={busy === "me"}>Save details</Button></form></Panel>
        <Panel title="Password"><form className="grid gap-4" onSubmit={submit("pw", (v) => call("POST", "/account/password", v), "Password changed. Other devices are signed out.")}><Field label="Current password">{(p) => <Input {...p} name="current" type="password" autoComplete="current-password" required />}</Field><Field label="New password" hint="At least 10 characters.">{(p) => <Input {...p} name="password" type="password" autoComplete="new-password" minLength={10} required />}</Field><Button type="submit" className="justify-self-start" busy={busy === "pw"}>Change password</Button></form></Panel>
        <Panel title="Delete account"><p className="mb-4 text-sm text-dim">Deletes your monitors, history, channels and status pages straight away. This can&rsquo;t be undone.</p><Button look="danger" onClick={() => setDel(true)}>Delete account</Button></Panel>
      </div>
      <Dialog open={del} onClose={() => { setDel(false); setError(null); }} title="Delete your account?"><form className="grid gap-4" onSubmit={async (e) => { e.preventDefault(); setError(null); try { await call("DELETE", "/account", Object.fromEntries(new FormData(e.currentTarget))); location.href = "/"; } catch (x) { setError(x as ApiError); } }}><Field label="Enter your password to confirm" error={error?.message}>{(p) => <Input {...p} name="password" type="password" autoComplete="current-password" required autoFocus />}</Field><div className="flex justify-end gap-2"><Button onClick={() => setDel(false)}>Keep account</Button><Button type="submit" look="danger">Delete account</Button></div></form></Dialog>
    </div>
  );
}
