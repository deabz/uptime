import type { Metadata } from "next";
import { ResetForm } from "@/components/auth-forms";
export const metadata: Metadata = { title: "Choose a new password", referrer: "no-referrer" };
export default async function Page({ searchParams }: { searchParams: Promise<{ token?: string }> }) { return <ResetForm token={String((await searchParams).token ?? "")} />; }
