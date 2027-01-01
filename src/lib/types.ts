import type { Channel, CheckTimings, Incident, Monitor, maintenanceWindows, sslCertificates, statusPages } from "@/server/db/schema";
import type { analytics } from "@/server/insights";
import type { GridCell, Range, Tick, Uptime } from "@/server/stats";

/** What a value looks like after a trip through JSON. */
export type Json<T> = T extends Date ? string : T extends (infer U)[] ? Json<U>[] : T extends object ? { [K in keyof T]: Json<T[K]> } : T;

export type MonitorView = Json<Omit<Monitor, "headersEnc" | "leaseToken" | "leaseUntil" | "userId" | "accountedAt">> & { headerNames: string[] };
export type MonitorCard = MonitorView & { uptime: Uptime | null; ticks: Tick[] };
export type Day = { day: string; up: number; down: number; maint: number };
export type IncidentView = Json<Incident> & { monitorName: string; target: string };
export type WindowView = Json<typeof maintenanceWindows.$inferSelect> & { monitorIds: string[] };
export type MonitorDetail = MonitorView & { uptime: Uptime; ssl: Json<typeof sslCertificates.$inferSelect> | null; channelIds: string[]; incidents: Json<Incident>[]; daily: Day[]; maintenance: Pick<WindowView, "id" | "title" | "startsAt" | "endsAt">[] };
export type Point = { at: string; avg: number | null; min: number | null; max: number | null; failures: number };
export type Series = { range: Range; points: Point[]; summary: { avg: number | null; min: number | null; max: number | null; checks: number; failures: number } };
export type CheckRow = { id: number; checkedAt: string; ok: boolean; status: string; httpStatus: number | null; responseMs: number | null; errorCode: string | null; errorMessage: string | null; ip: string | null; region: string; timings: CheckTimings | null; redirects: string[] | null };
export type DeliveryView = { id: string; kind: string; channelId: string; channelType: string; channelLabel: string; status: "pending" | "sent" | "delivered" | "failed"; attempts: number; lastError: string | null; createdAt: string; sentAt: string | null; nextAttemptAt: string; incidentId: string | null; monitorId: string | null; monitorName: string };
export type IncidentDetail = IncidentView & { events: { id: number; kind: string; message: string; at: string }[]; deliveries: DeliveryView[] };
export type ChannelView = Json<Pick<Channel, "id" | "type" | "name" | "label" | "enabled" | "onDown" | "onRecovery" | "onSsl" | "createdAt">> & { verified: boolean; secret?: string; mentionId?: string };
export type PageView = Json<typeof statusPages.$inferSelect> & { monitorIds: string[] };
export type Analytics = Json<Awaited<ReturnType<typeof analytics>>>;
export type Gap = { startedAt: string; endedAt: string };
export type Overview = {
  grid: Record<string, (GridCell | null)[]>; gaps: Gap[];
  total: number; counts: Partial<Record<string, number>>; uptime30d: number | null; avgResponseMs: number | null; incidentsTotal: number; incidentsActive: number;
  activity: { id: number; monitorId: string; name: string; at: string; ok: boolean; status: string; httpStatus: number | null; responseMs: number | null; error: string | null }[];
  active: { id: string; name: string; monitorId: string; startedAt: string; reason: string }[];
};
export type SessionView = { current: boolean; userAgent: string | null; ip: string | null; createdAt: string; lastSeenAt: string };
export type SystemView = { ok: boolean; workers: number; lastBeat: string | null; overdueMonitors: number; stuckAlerts: number; version: string | null; workerInWeb: boolean; externalHeartbeat: boolean; registrationOpen: boolean; gaps: Gap[]; email: string | null; sms: boolean; push: boolean; retentionDays: number };
export type Account = { id: string; email: string; name: string; timezone: string; emailVerified: boolean; createdAt: string; server: { email: boolean; sms: boolean; push: boolean; vapidPublicKey: string | null } };
