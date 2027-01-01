import type { Metadata } from "next";
import { Dashboard } from "@/components/dashboard";
export const metadata: Metadata = { title: "Monitors" };
export default function Page() { return <Dashboard />; }
