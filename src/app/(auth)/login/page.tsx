import type { Metadata } from "next";
import { LoginForm } from "@/components/auth-forms";
export const metadata: Metadata = { title: "Log in" };
export default async function Page({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  // Same-site paths only, so a crafted link cannot send people elsewhere after login.
  return <LoginForm next={typeof next === "string" && /^\/[a-z\d]/i.test(next) ? next : "/dashboard"} />;
}
