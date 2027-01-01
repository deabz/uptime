/** Applies a check result: state, incident, alerts, totals and history in one transaction. */
import { and, eq, gt, isNull, lt, or, sql } from "drizzle-orm";
import { db, transaction, type Tx } from "../db";
import {
  channels, checks, incidentEvents, incidents, maintenanceMonitors, maintenanceWindows, monitorChannels, monitors,
  rollups, sslCertificates, deliveries, type AlertPayload, type Monitor,
} from "../db/schema";
import { env } from "../env";
import { duration } from "../../lib/format";
import { uptimeFor } from "../stats";
import type { CheckResult } from "./checker";
import { decide } from "./state";

type Span = { from: Date; to: Date };
type Kind = "upSeconds" | "downSeconds" | "maintenanceSeconds";

/** Splits a span at hour boundaries and adds it to the hourly totals. */
async function addSpan(tx: Tx, monitorId: string, { from, to }: Span, kind: Kind) {
  let t = from.getTime();
  const end = to.getTime();
  while (t < end) {
    const hour = new Date(Math.floor(t / 3_600_000) * 3_600_000);
    const stop = Math.min(end, hour.getTime() + 3_600_000);
    // Rounding both ends against the epoch keeps the total exact over many spans.
    const seconds = Math.round(stop / 1000) - Math.round(t / 1000);
    if (seconds > 0)
      await tx.insert(rollups).values({ monitorId, hour, [kind]: seconds })
        .onConflictDoUpdate({ target: [rollups.monitorId, rollups.hour], set: { [kind]: sql`${rollups[kind]} + ${seconds}` } });
    t = stop;
  }
}

/** Records time as up or down, moving any part inside planned maintenance out of the uptime sum. */
async function account(tx: Tx, monitorId: string, from: Date, to: Date, kind: Kind, windows: Span[]) {
  let cursor = from.getTime();
  const end = to.getTime();
  for (const w of [...windows].sort((a, b) => +a.from - +b.from)) {
    const a = Math.max(cursor, +w.from), b = Math.min(end, +w.to);
    if (b <= a) continue;
    await addSpan(tx, monitorId, { from: new Date(cursor), to: new Date(a) }, kind);
    await addSpan(tx, monitorId, { from: new Date(a), to: new Date(b) }, "maintenanceSeconds");
    cursor = b;
  }
  await addSpan(tx, monitorId, { from: new Date(cursor), to }, kind);
}

/** Queues one alert per eligible channel. The unique dedupe key makes repeats impossible. */
export async function queueAlerts(tx: Tx, m: Pick<Monitor, "id" | "userId" | "notifyAll">, payload: AlertPayload, dedupe: string) {
  const pref = { down: channels.onDown, recovery: channels.onRecovery, ssl: channels.onSsl, test: channels.enabled }[payload.kind];
  const eligible = await tx.select().from(channels).where(and(
    eq(channels.userId, m.userId), eq(channels.enabled, true), eq(pref, true), sql`${channels.verifiedAt} is not null`,
    m.notifyAll ? undefined : sql`exists (select 1 from ${monitorChannels} mc where mc.monitor_id = ${m.id} and mc.channel_id = ${channels.id})`,
  ));
  if (!eligible.length) return 0;
  const rows = await tx.insert(deliveries).values(eligible.map((c) => ({
    userId: m.userId, channelId: c.id, monitorId: m.id, incidentId: payload.incidentId, kind: payload.kind,
    channelType: c.type, channelLabel: c.label, payload, dedupeKey: `${dedupe}:${c.id}`,
  }))).onConflictDoNothing({ target: deliveries.dedupeKey }).returning({ id: deliveries.id });
  return rows.length;
}

async function recordCertificate(tx: Tx, m: Monitor, r: CheckResult, suppress: boolean) {
  const c = r.cert;
  if (!c) return;
  const row = { ...c, trustError: c.trustError ?? null, altNames: c.altNames?.slice(0, 2000) ?? null, checkedAt: r.at };
  await tx.insert(sslCertificates).values({ monitorId: m.id, ...row }).onConflictDoUpdate({ target: sslCertificates.monitorId, set: row });
  const daysLeft = Math.floor((+c.validTo - +r.at) / 86_400_000);
  // Only the tightest threshold crossed: adding a monitor with 5 days left
  // sends one warning, not one for 30, 14 and 7.
  const crossed = m.sslExpiryDays.filter((d) => daysLeft <= d).sort((a, b) => a - b)[0];
  if (crossed === undefined || suppress) return;
  await queueAlerts(tx, m, {
    kind: "ssl", monitorId: m.id, monitorName: m.name, target: m.target, at: r.at.toISOString(),
    sslDaysLeft: daysLeft, sslValidTo: c.validTo.toISOString(),
  }, `ssl:${m.id}:${c.fingerprint}:${crossed}`);
}

export async function recordResult(monitorId: string, leaseToken: string, r: CheckResult) {
  return transaction(async (tx) => {
    const [m] = await tx.select().from(monitors).where(eq(monitors.id, monitorId)).for("update");
    // Paused, edited or taken over by another worker while the check ran: drop it.
    if (!m || m.leaseToken !== leaseToken || m.status === "PAUSED") return null;

    const since = m.accountedAt ?? r.at;
    const windows = (await tx.select({ from: maintenanceWindows.startsAt, to: maintenanceWindows.endsAt })
      .from(maintenanceWindows).innerJoin(maintenanceMonitors, eq(maintenanceMonitors.windowId, maintenanceWindows.id))
      .where(and(eq(maintenanceMonitors.monitorId, m.id), lt(maintenanceWindows.startsAt, r.at), gt(maintenanceWindows.endsAt, since))));
    const inMaintenance = windows.some((w) => w.from <= r.at && w.to > r.at);
    const [open] = await tx.select().from(incidents).where(and(eq(incidents.monitorId, m.id), isNull(incidents.resolvedAt)));

    // A long gap means the worker itself was offline. That time is unknown, so it's left out, and failures from before it no longer count.
    const maxGapMs = (3 * m.intervalSeconds + (m.failureThreshold + m.recoveryThreshold) * (m.retryIntervalSeconds + m.timeoutMs / 1000) + 120) * 1000;
    const gap = !!m.accountedAt && +r.at - +m.accountedAt > maxGapMs;
    const state = gap ? { ...m, consecutiveFailures: 0, consecutiveSuccesses: 0, firstFailureAt: null, firstSuccessAt: null } : m;
    const d = decide(state, m, { ok: r.ok, responseMs: r.responseMs, at: r.at, incidentOpen: !!open, inMaintenance });

    /* ---- uptime accounting ---- */
    const from = m.accountedAt && !gap ? m.accountedAt : r.at;
    const clamp = (t: Date | null) => new Date(Math.min(Math.max(+(t ?? r.at), +from), +r.at));
    const add = (a: Date, b: Date, k: Kind) => account(tx, m.id, a, b, k, windows);
    const undecided = d.outcome === "unconfirmed" || d.outcome === "recovering";
    if (d.outcome === "up" || d.outcome === "maintenance") await add(from, r.at, open ? "downSeconds" : "upSeconds");
    else if (d.outcome === "still_down") await add(from, r.at, "downSeconds");
    else if (d.outcome === "opened") { const t = clamp(d.firstFailureAt); await add(from, t, "upSeconds"); await add(t, r.at, "downSeconds"); }
    else if (d.outcome === "resolved") { const t = clamp(d.firstSuccessAt); await add(from, t, "downSeconds"); await add(t, r.at, "upSeconds"); }

    /* ---- incidents and alerts ---- */
    let incidentId = open?.id;
    if (d.outcome === "opened") {
      const startedAt = d.firstFailureAt!;
      const reason = r.errorMessage ?? "Check failed";
      const [inc] = await tx.insert(incidents).values({
        monitorId: m.id, userId: m.userId, startedAt, confirmedAt: r.at, reason, errorCode: r.errorCode, httpStatus: r.httpStatus, responseMs: r.responseMs,
      }).returning();
      incidentId = inc.id;
      const sent = await queueAlerts(tx, m, {
        kind: "down", monitorId: m.id, monitorName: m.name, target: m.target, at: startedAt.toISOString(), incidentId: inc.id,
        reason, httpStatus: r.httpStatus ?? null, responseMs: r.responseMs,
      }, `incident:${inc.id}:down`);
      await tx.insert(incidentEvents).values([
        { incidentId: inc.id, kind: "detected", message: `First failed check: ${reason}`, at: startedAt },
        { incidentId: inc.id, kind: "confirmed", message: `Confirmed down after ${d.consecutiveFailures} failed check${d.consecutiveFailures === 1 ? "" : "s"}`, at: r.at },
        { incidentId: inc.id, kind: "alert", message: sent ? `Queued ${sent} downtime alert${sent === 1 ? "" : "s"}` : "No notification channels are set up for this monitor", at: r.at },
      ]);
    } else if (d.outcome === "resolved" && open) {
      const resolvedAt = d.firstSuccessAt!;
      const seconds = Math.max(0, Math.round((+resolvedAt - +open.startedAt) / 1000));
      await tx.update(incidents).set({ resolvedAt }).where(eq(incidents.id, open.id));
      const up = await uptimeFor(m.id, tx);
      const sent = await queueAlerts(tx, m, {
        kind: "recovery", monitorId: m.id, monitorName: m.name, target: m.target, at: resolvedAt.toISOString(), incidentId: open.id,
        reason: open.reason, httpStatus: r.httpStatus ?? null, responseMs: r.responseMs, startedAt: open.startedAt.toISOString(),
        downtimeSeconds: seconds, uptime24h: up.d1, uptime30d: up.d30,
      }, `incident:${open.id}:recovery`);
      await tx.insert(incidentEvents).values({
        incidentId: open.id, kind: "recovered", at: resolvedAt,
        message: `Back online after ${duration(seconds)}${sent ? `. Queued ${sent} recovery alert${sent === 1 ? "" : "s"}` : ""}`,
      });
    }
    await recordCertificate(tx, m, r, inMaintenance);

    /* ---- history ---- */
    await tx.insert(checks).values({
      monitorId: m.id, checkedAt: r.at, ok: r.ok, status: d.status, httpStatus: r.httpStatus, responseMs: r.responseMs,
      errorCode: r.errorCode, errorMessage: r.errorMessage?.slice(0, 500), ip: r.ip, region: env().WORKER_REGION, timings: r.timings,
      redirects: r.redirects?.length ? r.redirects.map((u) => u.slice(0, 500)) : null,
    });
    const hour = new Date(Math.floor(+r.at / 3_600_000) * 3_600_000);
    const ms = r.ok ? r.responseMs : null;
    await tx.insert(rollups).values({
      monitorId: m.id, hour, checks: 1, failures: r.ok ? 0 : 1, responseCount: ms === null ? 0 : 1, responseSumMs: ms ?? 0, responseMinMs: ms, responseMaxMs: ms,
    }).onConflictDoUpdate({
      target: [rollups.monitorId, rollups.hour],
      set: {
        checks: sql`${rollups.checks} + 1`, failures: sql`${rollups.failures} + ${r.ok ? 0 : 1}`,
        responseCount: sql`${rollups.responseCount} + ${ms === null ? 0 : 1}`, responseSumMs: sql`${rollups.responseSumMs} + ${ms ?? 0}`,
        responseMinMs: sql`least(${rollups.responseMinMs}, ${ms}::int)`, responseMaxMs: sql`greatest(${rollups.responseMaxMs}, ${ms}::int)`,
      },
    });

    await tx.update(monitors).set({
      status: d.status, statusChangedAt: d.status === m.status ? m.statusChangedAt : r.at,
      consecutiveFailures: d.consecutiveFailures, consecutiveSuccesses: Math.min(d.consecutiveSuccesses, 1_000_000),
      firstFailureAt: d.firstFailureAt, firstSuccessAt: d.outcome === "resolved" || d.outcome === "up" ? null : d.firstSuccessAt,
      accountedAt: undecided ? from : r.at, lastCheckedAt: r.at, lastResponseMs: r.responseMs,
      lastSuccessAt: r.ok ? r.at : m.lastSuccessAt, lastFailureAt: r.ok ? m.lastFailureAt : r.at, lastError: r.ok ? null : r.errorMessage,
      nextCheckAt: new Date(Math.max(Date.now(), +r.at + d.nextCheckSeconds * 1000)), leaseToken: null, leaseUntil: null,
    }).where(eq(monitors.id, m.id));
    return { outcome: d.outcome, status: d.status, incidentId };
  });
}

/** Claims due monitors. SKIP LOCKED lets any number of workers share the table safely. */
export async function claimDue(limit: number): Promise<Monitor[]> {
  return transaction(async (tx) => {
    const due = await tx.select({ id: monitors.id }).from(monitors)
      .where(and(sql`${monitors.status} <> 'PAUSED'`,
        // No account may hold more than a third of the slots, so one with many hanging sites can't delay everyone else's checks.
        sql`${monitors.id} in (select id from (
          select id, row_number() over (partition by user_id order by next_check_at)
            + (select count(*) from monitors b where b.user_id = a.user_id and b.lease_until > now()) n
          from monitors a where next_check_at < now() and status <> 'PAUSED' and (lease_until is null or lease_until < now())) q where n <= ${Math.ceil(env().CHECK_CONCURRENCY * 0.3)})`,
         lt(monitors.nextCheckAt, sql`now()`), or(isNull(monitors.leaseUntil), lt(monitors.leaseUntil, sql`now()`))))
      .orderBy(monitors.nextCheckAt).limit(limit).for("update", { skipLocked: true });
    if (!due.length) return [];
    // If this worker dies, the lease expires and another one picks the monitor up.
    return tx.update(monitors).set({
      leaseToken: sql`gen_random_uuid()`, leaseUntil: sql`now() + make_interval(secs => ${monitors.timeoutMs} / 1000.0 + 30)`,
    }).where(sql`${monitors.id} in ${due.map((d) => d.id)}`).returning();
  });
}
