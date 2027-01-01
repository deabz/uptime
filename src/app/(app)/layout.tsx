import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { Shell } from "@/components/shell";
import { cookieName, userFromSession } from "@/server/auth";

export const dynamic = "force-dynamic";
export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await userFromSession((await cookies()).get(cookieName())?.value);
  if (!user) redirect("/login");
  return <Shell name={user.name} email={user.email}>{children}</Shell>;
}
