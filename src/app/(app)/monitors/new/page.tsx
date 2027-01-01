import type { Metadata } from "next";
import { MonitorForm } from "@/components/monitor-form";
import { PageHead } from "@/components/ui";
export const metadata: Metadata = { title: "Add a monitor" };
export default function Page() { return <><PageHead title="Add a monitor" /><MonitorForm /></>; }
