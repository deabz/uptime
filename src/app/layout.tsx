import type { Metadata, Viewport } from "next";
import { Providers } from "@/components/providers";
import { BRAND } from "@/lib/brand";
import "./globals.css";

const description = "Checks your websites every 5 minutes, day and night. Get an email or a text when one goes down, and another when it's back.";
export const metadata: Metadata = { title: { default: `${BRAND}: website monitoring that stays awake`, template: `%s | ${BRAND}` }, description, openGraph: { title: BRAND, description } };
export const viewport: Viewport = { themeColor: "#050506" };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return <html lang="en-GB"><body><Providers>{children}</Providers></body></html>;
}
