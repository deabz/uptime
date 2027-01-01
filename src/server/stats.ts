import { sql, type SQL } from "drizzle-orm";
import { db, type Tx } from "./db";

const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
export type Uptime = { d1: number | null; d7: number | null; d30: number | null; d90: number | null; d365: number | null };
export const RANGES = { "24h": 1, "7d": 7, "30d": 30, "90d": 90, "1y": 365 } as const;
export type Range = keyof typeof RANGES;

const rows = async <T>(q: SQL, tx: Tx | ReturnType<typeof db> = db()) => (await tx.execute(q)).rows as T[];

/** up / (up + down). Maintenance, pauses and worker gaps are in neither. */
const pct = (days: number) => sql`100.0 * sum(up_seconds) filter (where hour > now() - make_interval(days => ${days})) /
  nullif(sum(up_seconds + down_seconds) filter (where hour > now() - make_interval(days => ${days})), 0)`;

export async function uptimeMany(ids: string[], tx?: Tx): Promise<Map<string, Uptime>> {
  if (!ids.length) return new Map();
  const r = await rows<Record<string, string | null> & { id: string }>(sql`
    select monitor_id id, ${pct(1)} d1, ${pct(7)} d7, ${pct(30)} d30, ${pct(90)} d90, ${pct(365)} d365
    from check_rollups where monitor_id in ${ids} and hour > now() - interval '366 days' group by 1`, tx);
  return new Map(r.map((x) => [x.id, { d1: num(x.d1), d7: num(x.d7), d30: num(x.d30), d90: num(x.d90), d365: num(x.d365) }]));
}
export async function uptimeFor(id: string, tx?: Tx): Promise<Uptime> {
  return (await uptimeMany([id], tx)).get(id) ?? { d1: null, d7: null, d30: null, d90: null, d365: null };
}

/** The most recent checks for each monitor: the tick strip on every card. */
export async function recentTicks(ids: string[], n = 48) {
  if (!ids.length) return new Map<string, Tick[]>();
  const r = await rows<{ id: string; at: Date; s: string; ms: number | null }>(sql`
    select m.id, c.checked_at at, case when c.ok then c.status::text when c.status = 'MAINTENANCE' then 'MAINTENANCE' else 'DOWN' end s, c.response_ms ms
    from monitors m cross join lateral (
      select * from checks where monitor_id = m.id order by checked_at desc limit ${n}) c
    where m.id in ${ids} order by c.checked_at`);
  const out = new Map<string, Tick[]>();
  for (const x of r) (out.get(x.id) ?? out.set(x.id, []).get(x.id)!).push({ at: new Date(x.at).toISOString(), s: x.s, ms: x.ms });
  return out;
}
/** The last 24 hours for every monitor, in the same half-hour slots, so problems line up across sites. */
export async function dayGrid(userId: string) {
  const r = await rows<{ id: string; slot: number; n: string; failed: string; slow: string; maint: string; ms: string | null }>(sql`
    select m.id, 47 - floor(extract(epoch from now() - c.checked_at) / 1800)::int slot, count(*) n, count(*) filter (where not c.ok and c.status <> 'MAINTENANCE') failed,
      count(*) filter (where c.status = 'DEGRADED') slow, count(*) filter (where c.status = 'MAINTENANCE') maint, avg(c.response_ms) filter (where c.ok) ms
    from monitors m join checks c on c.monitor_id = m.id where m.user_id = ${userId} and c.checked_at > now() - interval '24 hours' and c.checked_at <= now() group by 1, 2`);
  const out: Record<string, (GridCell | null)[]> = {};
  for (const x of r) (out[x.id] ??= Array<GridCell | null>(48).fill(null))[Math.max(0, Math.min(47, x.slot))] =
    { n: Number(x.n), failed: Number(x.failed), slow: Number(x.slow), maint: Number(x.maint), ms: num(x.ms) === null ? null : Math.round(num(x.ms)!) };
  return out;
}
export type GridCell = { n: number; failed: number; slow: number; maint: number; ms: number | null };
export type Tick = { at: string; s: string; ms: number | null };

export async function dailyUptime(ids: string[], days: number) {
  if (!ids.length) return [];
  return (await rows<Record<string, unknown>>(sql`
    select monitor_id id, to_char(hour at time zone 'UTC', 'YYYY-MM-DD') as day, sum(up_seconds) up, sum(down_seconds) down, sum(maintenance_seconds) maint
    from check_rollups where monitor_id in ${ids} and hour >= date_trunc('day', now() at time zone 'UTC') at time zone 'UTC' - make_interval(days => ${days - 1})
    group by 1, 2 order by 2`)).map((r) => ({ id: String(r.id), day: String(r.day), up: Number(r.up), down: Number(r.down), maint: Number(r.maint) }));
}

/** Response-time series, bucketed so a chart never receives more than a few hundred points. */
export async function responseSeries(id: string, range: Range) {
  const days = RANGES[range];
  const q = range === "24h" || range === "7d"
    ? sql`select date_bin(${range === "24h" ? "5 minutes" : "30 minutes"}::interval, checked_at, '2000-01-01') at,
            avg(response_ms) filter (where ok) avg, min(response_ms) filter (where ok) min, max(response_ms) filter (where ok) max, count(*) filter (where not ok) failures
          from checks where monitor_id = ${id} and checked_at > now() - make_interval(days => ${days}) group by 1 order by 1`
    : sql`select date_bin(${range === "30d" ? "3 hours" : range === "90d" ? "12 hours" : "2 days"}::interval, hour, '2000-01-01') at,
            sum(response_sum_ms)::float / nullif(sum(response_count), 0) avg, min(response_min_ms) min, max(response_max_ms) max, sum(failures) failures
          from check_rollups where monitor_id = ${id} and hour > now() - make_interval(days => ${days}) group by 1 order by 1`;
  return (await rows<Record<string, unknown>>(q)).map((r) => ({
    at: new Date(r.at as string).toISOString(), avg: num(r.avg) === null ? null : Math.round(num(r.avg)!), min: num(r.min), max: num(r.max), failures: Number(r.failures),
  }));
}

export async function responseSummary(id: string, range: Range) {
  const [r] = await rows<Record<string, unknown>>(sql`
    select sum(response_sum_ms)::float / nullif(sum(response_count), 0) avg, min(response_min_ms) min, max(response_max_ms) max, sum(checks) checks, sum(failures) failures
    from check_rollups where monitor_id = ${id} and hour > now() - make_interval(days => ${RANGES[range]})`);
  return { avg: num(r.avg), min: num(r.min), max: num(r.max), checks: Number(r.checks ?? 0), failures: Number(r.failures ?? 0) };
}

export async function accountSummary(userId: string) {
  const [[r], [i]] = await Promise.all([
    rows<Record<string, unknown>>(sql`
      select 100.0 * sum(up_seconds) / nullif(sum(up_seconds + down_seconds), 0) uptime,
        sum(response_sum_ms) filter (where hour > now() - interval '1 day')::float / nullif(sum(response_count) filter (where hour > now() - interval '1 day'), 0) avg_ms
      from check_rollups r join monitors m on m.id = r.monitor_id where m.user_id = ${userId} and hour > now() - interval '30 days'`),
    rows<Record<string, unknown>>(sql`select count(*) total, count(*) filter (where resolved_at is null) active from incidents where user_id = ${userId}`),
  ]);
  return { uptime30d: num(r.uptime), avgResponseMs: num(r.avg_ms), incidentsTotal: Number(i.total), incidentsActive: Number(i.active) };
}
