import { sql } from "drizzle-orm";
import { db } from "./db";
import { ms, percent } from "../lib/format";
import { RANGES, type Range } from "./stats";

const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));
type Row = Record<string, unknown>;
const q = async (s: ReturnType<typeof sql>) => (await db().execute(s)).rows as Row[];

export type Insight = { severity: "bad" | "warn" | "good"; title: string; detail: string; monitorId?: string };

export async function analytics(userId: string, range: Range) {
  const days = RANGES[range];
  const since = sql`now() - make_interval(days => ${days})`;
  // Downtime clipped to the chosen range, so an older outage isn't over-counted.
  const secs = sql`extract(epoch from coalesce(i.resolved_at, now()) - greatest(i.started_at, ${since}))`;
  const hit = sql`i.user_id = ${userId} and coalesce(i.resolved_at, now()) > ${since}`;

  const [totals, months, perMonitor, incidentTotals, longest, perDay, causes] = await Promise.all([
    q(sql`select 100.0 * sum(up_seconds) / nullif(sum(up_seconds + down_seconds), 0) uptime, sum(response_sum_ms)::float / nullif(sum(response_count), 0) avg,
            sum(checks) checks from check_rollups r join monitors m on m.id = r.monitor_id where m.user_id = ${userId} and hour > ${since}`),
    q(sql`select to_char(hour, 'YYYY-MM') as month, 100.0 * sum(up_seconds) / nullif(sum(up_seconds + down_seconds), 0) uptime, sum(down_seconds) down
          from check_rollups r join monitors m on m.id = r.monitor_id where m.user_id = ${userId} and hour > now() - interval '365 days' group by 1 order by 1`),
    q(sql`select m.id, m.name, 100.0 * sum(up_seconds) / nullif(sum(up_seconds + down_seconds), 0) uptime, sum(down_seconds) down,
            sum(response_sum_ms)::float / nullif(sum(response_count), 0) avg,
            (select count(*) from incidents i where i.monitor_id = m.id and i.started_at > ${since}) incidents
          from check_rollups r join monitors m on m.id = r.monitor_id where m.user_id = ${userId} and hour > ${since} group by m.id, m.name order by uptime nulls last, down desc`),
    q(sql`select count(*) as total, sum(${secs}) as down from incidents i where ${hit}`),
    q(sql`select i.id, m.name, ${secs} secs, i.reason from incidents i join monitors m on m.id = i.monitor_id where ${hit} order by secs desc limit 1`),
    q(sql`with b as (select date_bin(${days <= 7 ? "1 day" : days <= 90 ? "3 days" : "14 days"}::interval, hour, '2000-01-01') at, * from check_rollups r join monitors m on m.id = r.monitor_id
            where m.user_id = ${userId} and hour > ${since})
          select at, 100.0 * sum(up_seconds) / nullif(sum(up_seconds + down_seconds), 0) uptime, sum(response_sum_ms)::float / nullif(sum(response_count), 0) avg, sum(down_seconds) down from b group by 1 order by 1`),
    q(sql`select coalesce(error_code, 'UNKNOWN') code, count(*) n from incidents i where ${hit} group by 1 order by 2 desc limit 6`),
  ]);

  return {
    range,
    uptime: n(totals[0]?.uptime), avgResponseMs: n(totals[0]?.avg), checks: n(totals[0]?.checks) ?? 0,
    incidents: n(incidentTotals[0]?.total) ?? 0, downtimeSeconds: Math.round(n(incidentTotals[0]?.down) ?? 0),
    longest: longest[0] ? { id: String(longest[0].id), name: String(longest[0].name), seconds: Math.round(n(longest[0].secs) ?? 0), reason: String(longest[0].reason) } : null,
    months: months.map((m) => ({ month: String(m.month), uptime: n(m.uptime), downSeconds: n(m.down) })),
    monitors: perMonitor.map((m) => ({ id: String(m.id), name: String(m.name), uptime: n(m.uptime), downSeconds: n(m.down) ?? 0, avg: n(m.avg), incidents: n(m.incidents) ?? 0 })),
    series: perDay.map((d) => ({ at: new Date(d.at as string).toISOString(), uptime: n(d.uptime), avg: n(d.avg) === null ? null : Math.round(n(d.avg)!), downSeconds: n(d.down) ?? 0 })),
    causes: causes.map((c) => ({ code: c.code as string, count: Number(c.n) })),
    insights: await insights(userId),
  };
}

/** Plain rules over real history. Each needs enough data to mean something, or it stays quiet. */
export async function insights(userId: string): Promise<Insight[]> {
  const out: Insight[] = [];
  const [repeat, byHour, slow, flaky, trend] = await Promise.all([
    q(sql`select m.id, m.name, count(*) n, mode() within group (order by i.reason) reason from incidents i join monitors m on m.id = i.monitor_id
          where i.user_id = ${userId} and i.started_at > now() - interval '7 days' group by 1, 2 having count(*) >= 3 order by 3 desc limit 3`),
    q(sql`with x as (select m.id, m.name, extract(hour from i.started_at at time zone u.timezone)::int h from incidents i join monitors m on m.id = i.monitor_id join users u on u.id = i.user_id
            where i.user_id = ${userId} and i.started_at > now() - interval '60 days')
          select id, name, h, count(*) n, sum(count(*)) over (partition by id) total from x group by 1, 2, 3 having count(*) >= 3 order by 4 desc limit 3`),
    q(sql`with x as (select m.id, m.name,
            sum(response_sum_ms) filter (where hour > now() - interval '1 day')::float / nullif(sum(response_count) filter (where hour > now() - interval '1 day'), 0) recent,
            sum(response_sum_ms) filter (where hour <= now() - interval '1 day')::float / nullif(sum(response_count) filter (where hour <= now() - interval '1 day'), 0) base,
            sum(response_count) filter (where hour > now() - interval '1 day') rc, sum(response_count) filter (where hour <= now() - interval '1 day') bc
          from check_rollups r join monitors m on m.id = r.monitor_id where m.user_id = ${userId} and hour > now() - interval '8 days' group by 1, 2)
          select * from x where rc >= 20 and bc >= 50 and recent > base * 1.5 and recent - base > 100 order by recent / base desc limit 3`),
    q(sql`select m.id, m.name, sum(failures) f, sum(checks) c from check_rollups r join monitors m on m.id = r.monitor_id
          where m.user_id = ${userId} and hour > now() - interval '7 days' and not exists (select 1 from incidents i where i.monitor_id = m.id and i.started_at > now() - interval '7 days')
          group by 1, 2 having sum(failures) >= 5 and sum(checks) >= 50 order by 3 desc limit 3`),
    q(sql`select 100.0 * sum(up_seconds) filter (where hour > now() - interval '30 days') / nullif(sum(up_seconds + down_seconds) filter (where hour > now() - interval '30 days'), 0) cur,
            100.0 * sum(up_seconds) filter (where hour <= now() - interval '30 days') / nullif(sum(up_seconds + down_seconds) filter (where hour <= now() - interval '30 days'), 0) prev
          from check_rollups r join monitors m on m.id = r.monitor_id where m.user_id = ${userId} and hour > now() - interval '60 days'`),
  ]);
  for (const r of repeat) out.push({ severity: "bad", monitorId: r.id as string, title: `${r.name} keeps going down`, detail: `${r.n} outages in the last 7 days. Most common cause: ${r.reason}.` });
  for (const r of byHour) if (Number(r.n) / Number(r.total) >= 0.5)
    out.push({ severity: "warn", monitorId: r.id as string, title: `${r.name} tends to fail around ${String(r.h).padStart(2, "0")}:00`, detail: `${r.n} of its ${r.total} outages in the last 60 days started in that hour. Check for scheduled jobs, backups or deploys.` });
  for (const r of slow) out.push({ severity: "warn", monitorId: r.id as string, title: `${r.name} is slower than usual`, detail: `Averaging ${ms(n(r.recent))} over the last day, against ${ms(n(r.base))} the week before.` });
  for (const r of flaky) out.push({ severity: "warn", monitorId: r.id as string, title: `${r.name} is flaky`, detail: `${r.f} of ${r.c} checks failed this week, but each recovered before it counted as an outage.` });
  const cur = n(trend[0]?.cur), prev = n(trend[0]?.prev);
  if (cur !== null && prev !== null && Math.abs(cur - prev) >= 0.05)
    out.push(cur > prev ? { severity: "good", title: "Uptime is improving", detail: `${percent(cur)} over the last 30 days, up from ${percent(prev)} in the 30 days before.` }
      : { severity: "bad", title: "Uptime is slipping", detail: `${percent(cur)} over the last 30 days, down from ${percent(prev)} in the 30 days before.` });
  return out;
}
