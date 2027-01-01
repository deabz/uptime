import type { Metadata, Viewport } from "next";
import { connection } from "next/server";
import { Providers } from "@/components/providers";
import { BRAND } from "@/lib/brand";
import "./globals.css";

const description = "Checks your websites every 5 minutes, day and night. Get an email or a text when one goes down, and another when it's back.";
export const metadata: Metadata = { title: { default: `${BRAND}: website monitoring that stays awake`, template: `%s | ${BRAND}` }, description, openGraph: { title: BRAND, description }, appleWebApp: { capable: true, title: BRAND, statusBarStyle: "black" } };
export const viewport: Viewport = { themeColor: "#050506", viewportFit: "cover" };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  await connection(); // every page is rendered per request, so each gets its own script nonce
  return <html lang="en-GB"><body><Providers>{children}</Providers></body></html>;
}
