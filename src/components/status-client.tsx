"use client";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { dateTime } from "@/lib/format";
export function AutoRefresh() { const r = useRouter(); useEffect(() => { const t = setInterval(() => r.refresh(), 60_000); return () => clearInterval(t); }, [r]); return null; }
/** Renders in UTC on the server, then in the visitor's own time zone. */
export function LocalTime({ at }: { at: string }) { const [local, set] = useState(false); useEffect(() => set(true), []); return <time dateTime={at}>{dateTime(at, local ? Intl.DateTimeFormat().resolvedOptions().timeZone : "UTC")}</time>; }
