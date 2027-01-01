import { sql } from "drizzle-orm";
import { db } from "./db";

/** Fixed window kept in Postgres, so limits hold across every web instance. Returns seconds to wait, or 0. */
export async function rateLimit(key: string, max: number, windowSeconds: number): Promise<number> {
  const r = await db().execute(sql`
    insert into rate_limits as r (key, count, reset_at) values (${key}, 1, now() + make_interval(secs => ${windowSeconds}))
    on conflict (key) do update set count = case when r.reset_at < now() then 1 else r.count + 1 end,
      reset_at = case when r.reset_at < now() then excluded.reset_at else r.reset_at end
    returning count, ceil(extract(epoch from reset_at - now()))::int wait`);
  return Number(r.rows[0].count) > max ? Math.max(1, Number(r.rows[0].wait)) : 0;
}
