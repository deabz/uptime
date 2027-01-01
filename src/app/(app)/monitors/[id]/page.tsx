import type { Metadata } from "next";
import { MonitorPage } from "@/components/monitor-page";
export const metadata: Metadata = { title: "Monitor" };
export default async function Page({ params }: { params: Promise<{ id: string }> }) { return <MonitorPage id={(await params).id} />; }
