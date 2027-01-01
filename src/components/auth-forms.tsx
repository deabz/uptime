"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { ApiError, call } from "@/lib/api";
import { Button, Field, Input, LinkButton } from "./ui";

const link = "font-semibold text-ink underline decoration-white/30 underline-offset-4 hover:decoration-white";

function useForm(submit: (v: Record<string, string>) => Promise<unknown>) {
  const [busy, setBusy] = useState(false), [error, setError] = useState<ApiError | null>(null);
  const onSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault(); setBusy(true); setError(null);
    try { await submit(Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>); } catch (x) { setError(x as ApiError); setBusy(false); }
  };
  return { busy, setBusy, onSubmit, err: (f: string) => (error?.field === f ? error.message : undefined), top: error && !error.field ? error.message : null };
}
const Shell = ({ title, sub, children }: { title: string; sub?: ReactNode; children: ReactNode }) => <><h1 className="display text-3xl">{title}</h1>{sub && <p className="mt-2 text-dim">{sub}</p>}<div className="mt-7">{children}</div></>;
const Top = ({ text }: { text: string | null }) => (text ? <p role="alert" className="rounded-[10px] border border-down/30 bg-down/10 px-3 py-2.5 text-sm">{text}</p> : null);

export function LoginForm({ next, open }: { next: string; open: boolean }) {
  const router = useRouter();
  const f = useForm(async (v) => { await call("POST", "/auth/login", v); router.replace(next); router.refresh(); });
  return <Shell title="Log in" sub={open && <>New here? <Link href="/register" className={link}>Create an account</Link></>}><form onSubmit={f.onSubmit} className="grid gap-4"><Top text={f.top} />
    <Field label="Email" error={f.err("email")}>{(p) => <Input {...p} name="email" type="email" autoComplete="email" required autoFocus />}</Field>
    <Field label="Password" error={f.err("password")}>{(p) => <Input {...p} name="password" type="password" autoComplete="current-password" required />}</Field>
    <Button type="submit" look="primary" busy={f.busy}>Log in</Button><Link href="/forgot" className="text-sm text-dim hover:text-ink">Forgot your password?</Link></form></Shell>;
}
export function RegisterForm() {
  const router = useRouter();
  const f = useForm(async (v) => { await call("POST", "/auth/register", { ...v, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }); router.replace("/dashboard"); router.refresh(); });
  return <Shell title="Create your account" sub={<>Already have one? <Link href="/login" className={link}>Log in</Link></>}><form onSubmit={f.onSubmit} className="grid gap-4"><Top text={f.top} />
    <Field label="Name" error={f.err("name")}>{(p) => <Input {...p} name="name" autoComplete="name" required autoFocus />}</Field>
    <Field label="Email" hint="Alerts go here once you've confirmed it." error={f.err("email")}>{(p) => <Input {...p} name="email" type="email" autoComplete="email" required />}</Field>
    <Field label="Password" hint="At least 10 characters." error={f.err("password")}>{(p) => <Input {...p} name="password" type="password" autoComplete="new-password" minLength={10} required />}</Field>
    <Button type="submit" look="primary" busy={f.busy}>Create account</Button></form></Shell>;
}
export const Closed = () => <Shell title="Sign-ups are closed" sub="This site is private. If you already have an account, you can still log in."><LinkButton look="primary" href="/login">Log in</LinkButton></Shell>;
export function ForgotForm() {
  const [sent, setSent] = useState(false);
  const f = useForm(async (v) => { await call("POST", "/auth/forgot", v); setSent(true); });
  if (sent) return <Shell title="Check your inbox" sub="If that address has an account, a reset link is on its way. It works for one hour."><LinkButton href="/login">Back to log in</LinkButton></Shell>;
  return <Shell title="Reset your password" sub="We'll email you a link to choose a new one."><form onSubmit={f.onSubmit} className="grid gap-4"><Top text={f.top} /><Field label="Email" error={f.err("email")}>{(p) => <Input {...p} name="email" type="email" autoComplete="email" required autoFocus />}</Field><Button type="submit" look="primary" busy={f.busy}>Send reset link</Button></form></Shell>;
}
export function ResetForm({ token }: { token: string }) {
  const [done, setDone] = useState(false);
  const f = useForm(async (v) => { await call("POST", "/auth/reset", { ...v, token }); setDone(true); });
  if (done) return <Shell title="Password changed" sub="You've been signed out everywhere else."><LinkButton look="primary" href="/login">Log in</LinkButton></Shell>;
  return <Shell title="Choose a new password"><form onSubmit={f.onSubmit} className="grid gap-4"><Top text={f.top ?? f.err("token") ?? null} /><Field label="New password" hint="At least 10 characters." error={f.err("password")}>{(p) => <Input {...p} name="password" type="password" autoComplete="new-password" minLength={10} required autoFocus />}</Field><Button type="submit" look="primary" busy={f.busy}>Change password</Button></form></Shell>;
}
export function VerifyEmail({ token }: { token: string }) {
  const [state, setState] = useState<"busy" | "ok" | string>("busy"), once = useRef(false);
  useEffect(() => { if (once.current) return; once.current = true; call("POST", "/auth/verify", { token }).then(() => setState("ok"), (e) => setState(e.message)); }, [token]);
  if (state === "busy") return <Shell title="Confirming your email" sub="One moment."><div className="skeleton h-10" /></Shell>;
  return <Shell title={state === "ok" ? "Email confirmed" : "That didn't work"} sub={state === "ok" ? "Downtime alerts will now arrive at this address." : state}><LinkButton look="primary" href="/dashboard">Open dashboard</LinkButton></Shell>;
}
