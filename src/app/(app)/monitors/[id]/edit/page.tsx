"use client";
import { use } from "react";
import { MonitorForm } from "@/components/monitor-form";
import { Failed, Loading, PageHead } from "@/components/ui";
import { useApi } from "@/lib/api";
import type { MonitorDetail } from "@/lib/types";
export default function Page({ params }: { params: Promise<{ id: string }> }) {
  const { data, error } = useApi<MonitorDetail>(`/monitors/${use(params).id}`);
  return error && !data ? <Failed error={error} /> : !data ? <Loading /> : <><PageHead title={`Edit ${data.name}`} /><MonitorForm monitor={data} /></>;
}
