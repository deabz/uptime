/** The monitoring worker. Run as many copies as you like: Postgres row locks share the work. */
import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { sql } from "drizzle-orm";
import { db, transaction } from "./db";
import { dbErrorReason } from "./db/explain";
import { workerHeartbeats } from "./db/schema";
import type { Monitor } from "./db/schema";
import { runCheck } from "./engine/checker";
import { connectionWorks, NETWORK_ERRORS } from "./engine/connectivity";
import { claimDue, recordResult } from "./engine/record";
import { env } from "./env";
import { log } from "./log";
import { dispatchDue } from "./notify/dispatch";

const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((r) => {
  if (signal.aborted) return r();
  const t = setTimeout(done, ms);
  function done() { clearTimeout(t); signal.removeEventListener("abort", done); r(); }
  signal.addEventListener("abort", done);
});

/** Which commit is running. Render sets this; other hosts can pass GIT_COMMIT. */
export const version = () => (process.env.RENDER_GIT_COMMIT || process.env.GIT_COMMIT || "").slice(0, 7) || null;

/** Runs one check and records it. A failure that's really our own connection is set aside and tried again. */
export async function checkOne(m: Monitor) {
  const r = await runCheck(m);
  if (!r.ok && NETWORK_ERRORS.has(r.errorCode!) && !(await connectionWorks())) {
    log.warn({ monitor: m.id, code: r.errorCode }, "this server looks offline: check set aside");
    await db().execute(sql`update monitors set lease_token = null, lease_until = null, next_check_at = now() + interval '20 seconds' where id = ${m.id} and lease_token = ${m.leaseToken}`);
    return null;
  }
  return recordResult(m.id, m.leaseToken!, r);
}

/** Claims and runs everything due right now. Exported for tests. */
export async function runDueOnce(limit = 50) {
  const due = await claimDue(limit);
  return Promise.all(due.map(checkOne));
}

/** Deletes old rows in batches so cleanup never holds a long lock. */
export async function housekeeping() {
  const e = env();
  await transaction(async (tx) => {
    const lock = await tx.execute(sql`select pg_try_advisory_xact_lock(718281828) ok`);
    if (!lock.rows[0].ok) return; // another worker is on it
    for (;;) {
      const r = await tx.execute(sql`delete from checks where id in (select id from checks where checked_at < now() - make_interval(days => ${e.RAW_RETENTION_DAYS}) limit 10000)`);
      if ((r.rowCount ?? 0) < 10_000) break;
    }
    await tx.execute(sql`delete from check_rollups where hour < now() - make_interval(days => ${e.ROLLUP_RETENTION_DAYS})`);
    await tx.execute(sql`delete from notification_deliveries where created_at < now() - interval '180 days' and status <> 'pending'`);
    await tx.execute(sql`delete from sessions where expires_at < now()`);
    await tx.execute(sql`delete from auth_tokens where expires_at < now()`);
    await tx.execute(sql`delete from rate_limits where reset_at < now()`);
    await tx.execute(sql`delete from worker_heartbeats where last_beat_at < now() - interval '30 days'`);
    await tx.execute(sql`delete from monitoring_gaps where ended_at < now() - interval '90 days'`);
  });
}

export function startWorker() {
  const e = env();
  const workerId = `${hostname()}-${randomUUID().slice(0, 8)}`;
  const stop = new AbortController();
  const startedAt = new Date();
  const inFlight = new Set<Promise<unknown>>();
  let lastTick = Date.now(), lastDispatch = Date.now(), checksRun = 0;

  /** Runs forever. A lost database connection backs off and reconnects instead of crashing. */
  const loop = async (name: string, every: number, fn: () => Promise<number | void>) => {
    let failures = 0;
    while (!stop.signal.aborted) {
      let wait = every;
      try { wait = (await fn()) ?? every; failures = 0; }
      catch (err) { failures++; wait = Math.min(30_000, 500 * 2 ** failures); log.error({ loop: name, err: dbErrorReason(err), retryMs: wait }, "worker loop error"); }
      await sleep(wait, stop.signal);
    }
  };

  // Has to finish before this worker's first heartbeat, which would hide the gap.
  const gapNoted = noteGap(startedAt).catch((err) => log.error({ err: dbErrorReason(err) }, "could not check for a monitoring gap"));

  const loops = [
    loop("checks", 1000, async () => {
      const room = e.CHECK_CONCURRENCY - inFlight.size;
      if (room <= 0) { lastTick = Date.now(); return 50; }
      const due = await claimDue(room);
      lastTick = Date.now();
      for (const m of due) {
        const p = checkOne(m).then((r) => {
          checksRun++;
          if (r && (r.outcome === "opened" || r.outcome === "resolved")) log.info({ monitor: m.id, outcome: r.outcome, incident: r.incidentId }, "incident change");
        }).catch((err) => log.error({ monitor: m.id, err: dbErrorReason(err) }, "could not record check")).finally(() => inFlight.delete(p));
        inFlight.add(p);
      }
      return due.length === room ? 50 : 1000;
    }),
    loop("alerts", 1000, async () => { const n = await dispatchDue(); lastDispatch = Date.now(); return n ? 50 : 1000; }),
    loop("heartbeat", 10_000, async () => {
      await gapNoted;
      const row = { region: e.WORKER_REGION, startedAt, lastBeatAt: new Date(), lastTickAt: new Date(lastTick), checksRun, inFlight: inFlight.size };
      await db().insert(workerHeartbeats).values({ workerId, ...row }).onConflictDoUpdate({ target: workerHeartbeats.workerId, set: row });
    }),
    loop("housekeeping", 3_600_000, () => housekeeping()),
    // A dead man's switch held by someone else: if these pings stop, for any
    // reason at all, the outside service raises the alarm.
    e.HEARTBEAT_URL ? loop("external-heartbeat", 60_000, async () => {
      if (Date.now() - lastTick > 90_000 || Date.now() - lastDispatch > 180_000) { log.error("worker loops stalled: withholding external heartbeat"); return; }
      await fetch(e.HEARTBEAT_URL!, { signal: AbortSignal.timeout(10_000) }).then((r) => { if (!r.ok) throw new Error(`heartbeat HTTP ${r.status}`); });
    }) : Promise.resolve(),
  ];
  if (e.UNSAFE_TEST_ALLOW_HOSTS) log.warn({ hosts: e.UNSAFE_TEST_ALLOW_HOSTS }, "SSRF exemptions active: test environments only");
  log.info({ workerId, region: e.WORKER_REGION, concurrency: e.CHECK_CONCURRENCY }, "worker started");

  return {
    workerId,
    /** Stops claiming work, lets running checks finish, then returns. */
    async stop() {
      stop.abort();
      await Promise.race([Promise.allSettled([...loops, ...inFlight]), new Promise((r) => setTimeout(r, 25_000))]);
      await db().execute(sql`update worker_heartbeats set last_beat_at = now(), last_tick_at = null where worker_id = ${workerId}`).catch(() => {});
      log.info({ workerId, checksRun }, "worker stopped");
    },
  };
}

const GAP_SECONDS = 180;
/** Called as a worker starts. If none has reported for a while, nobody was watching: write that down. */
export async function noteGap(now: Date) {
  const r = await db().execute(sql`insert into monitoring_gaps (started_at, ended_at)
    select seen, ${now.toISOString()}::timestamptz from (select greatest((select max(last_beat_at) from worker_heartbeats), (select max(last_checked_at) from monitors)) seen) x
    where seen < ${now.toISOString()}::timestamptz - make_interval(secs => ${GAP_SECONDS}) returning started_at`);
  if (r.rows.length) log.warn({ since: r.rows[0].started_at }, "no worker was running: checks were missed");
}
export async function recentGaps(days: number) {
  const r = await db().execute(sql`select started_at, ended_at from monitoring_gaps where ended_at > now() - make_interval(days => ${days}) order by ended_at desc limit 50`);
  return r.rows.map((x) => ({ startedAt: new Date(x.started_at as string).toISOString(), endedAt: new Date(x.ended_at as string).toISOString() }));
}

export async function workerHealth() {
  const r = await db().execute(sql`select count(*) filter (where last_beat_at > now() - interval '45 seconds' and last_tick_at > now() - interval '60 seconds') alive,
    max(last_beat_at) last_beat, (select count(*) from monitors where next_check_at < now() - interval '5 minutes' and (lease_until is null or lease_until < now())) overdue,
    (select count(*) from notification_deliveries where status = 'pending' and kind <> 'recovery' and next_attempt_at < now() - interval '5 minutes') stuck from worker_heartbeats`);
  const x = r.rows[0];
  const alive = Number(x.alive), overdue = Number(x.overdue), stuckAlerts = Number(x.stuck);
  return { ok: alive > 0 && overdue === 0 && stuckAlerts === 0, workers: alive, lastBeat: x.last_beat, overdueMonitors: overdue, stuckAlerts };
}
