import type { Metadata } from "next";
import { VerifyEmail } from "@/components/auth-forms";
export const metadata: Metadata = { title: "Confirm your email", referrer: "no-referrer" };
export default async function Page({ searchParams }: { searchParams: Promise<{ token?: string }> }) { return <VerifyEmail token={String((await searchParams).token ?? "")} />; }
