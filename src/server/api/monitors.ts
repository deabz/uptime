import { and, desc, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import { Hono, type Context } from "hono";
import net from "node:net";
import { z } from "zod";
import { decryptJson, encryptJson } from "../crypto";
import { db, transaction, type Tx } from "../db";
import { checks, incidentEvents, incidents, maintenanceMonitors, maintenanceWindows, monitorChannels, monitors, sslCertificates, type Monitor } from "../db/schema";
import { env } from "../env";
import { runCheck } from "../engine/checker";
import { assertHostAllowed } from "../engine/ssrf";
import { accountSummary, dailyUptime, dayGrid, RANGES, recentTicks, responseSeries, responseSummary, uptimeFor, uptimeMany, type Range } from "../stats";
import { recentGaps } from "../worker";
import { body, csv, csvResponse, fail, limit, notFound, ownChannels, ownMonitors, parse, requireUser, uuid, type AppEnv } from "./core";

const FORBIDDEN_HEADERS = new Set(["host", "content-length", "connection", "transfer-encoding", "upgrade", "expect", "te", "trailer", "proxy-authorization"]);
const headerMap = z.record(
  z.string().regex(/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,80}$/, "Header names can't contain spaces or symbols").refine((k) => !FORBIDDEN_HEADERS.has(k.toLowerCase()), "That header is set automatically"),
  z.string().max(4000).regex(/^[\t\x20-\x7e]*$/, "Header values must be plain text").nullable(), // null: keep the saved value
).refine((h) => Object.keys(h).length <= 20, "Up to 20 headers");

const fields = z.object({
  name: z.string().trim().min(1, "Give this monitor a name").max(100),
  type: z.enum(["http", "tcp", "dns"]).default("http"),
  target: z.string().trim().min(1, "Enter an address to monitor").max(2000),
  groupName: z.string().trim().max(60).nullish().transform((v) => v || null),
  tags: z.array(z.string().trim().min(1).max(30)).max(10).default([]).transform((t) => [...new Set(t)]),
  intervalSeconds: z.number().int().min(60, "The shortest interval is 1 minute").max(86_400).default(300),
  timeoutMs: z.number().int().min(1000).max(60_000).default(10_000),
  retryIntervalSeconds: z.number().int().min(10).max(600).default(30),
  failureThreshold: z.number().int().min(1).max(10).default(3),
  recoveryThreshold: z.number().int().min(1).max(10).default(1),
  degradedMs: z.number().int().min(50).max(60_000).nullable().default(3000),
  method: z.enum(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]).default("GET"),
  headers: headerMap.optional(),
  body: z.string().max(20_000).nullish().transform((v) => v || null),
  expectedStatus: z.string().trim().regex(/^[1-5]\d\d(-[1-5]\d\d)?(\s*,\s*[1-5]\d\d(-[1-5]\d\d)?)*$/, "Use codes or ranges, for example 200-299, 301").default("200-299"),
  keyword: z.string().max(500).nullish().transform((v) => v || null),
  keywordAbsent: z.boolean().default(false),
  jsonAssertions: z.array(z.object({ path: z.string().trim().min(1, "Enter a JSON path").max(200), op: z.enum(["eq", "neq", "exists", "contains", "gt", "lt"]), value: z.string().max(500).optional() })).max(10).default([]),
  followRedirects: z.boolean().default(true),
  verifyTls: z.boolean().default(true),
  sslExpiryDays: z.array(z.number().int().min(1).max(90)).max(6).default([30, 14, 7, 1]),
  dnsRecordType: z.enum(["A", "AAAA", "CNAME", "MX", "TXT", "NS"]).default("A"),
  dnsExpected: z.string().trim().max(500).nullish().transform((v) => v || null),
  notifyAll: z.boolean().default(true),
  channelIds: z.array(z.uuid()).max(50).optional(),
});

/** Normalises and checks the address for its type. The worker checks again at connect time. */
const withTarget = fields.superRefine((m, ctx) => {
  const bad = (message: string) => ctx.addIssue({ code: "custom", path: ["target"], message });
  try {
    if (m.type === "http") {
      if (!/^[a-z][a-z\d+.-]*:\/\//i.test(m.target)) m.target = `https://${m.target}`;
      let u: URL;
      try { u = new URL(m.target); } catch { return bad("That isn't a valid web address"); }
      if (!/^https?:$/.test(u.protocol)) return bad("Only http:// and https:// addresses can be monitored");
      if (u.username || u.password) return bad("Put credentials in a custom header, not in the address");
      u.hash = "";
      assertHostAllowed(u.hostname, Number(u.port) || (u.protocol === "https:" ? 443 : 80));
      m.target = u.href;
    } else if (m.type === "tcp") {
      const x = m.target.match(/^(\[[\da-f:.]+\]|[^:\s/]+):(\d{1,5})$/i);
      if (!x) return bad("Use host:port, for example db.example.com:5432");
      assertHostAllowed(x[1], Number(x[2]));
    } else {
      m.target = m.target.toLowerCase().replace(/\.$/, "");
      if (net.isIP(m.target) || !/^([a-z\d_]([a-z\d_-]{0,61}[a-z\d])?\.)+[a-z\d-]{2,63}$/.test(m.target)) return bad("Enter a domain name, for example example.com");
      assertHostAllowed(m.target, 53);
    }
  } catch (e) { bad((e as Error).message); }
});

/** Saved headers usually hold credentials, so only their names ever leave the server. */
export const view = ({ headersEnc, leaseToken, leaseUntil, userId, accountedAt, ...m }: Monitor) => ({
  ...m, headerNames: headersEnc ? Object.keys(decryptJson<Record<string, string>>(headersEnc)) : [],
});

function mergeHeaders(input: Record<string, string | null> | undefined, saved: string | null, sameOrigin: boolean) {
  const old = saved && sameOrigin ? decryptJson<Record<string, string>>(saved) : {};
  const next = input ? Object.fromEntries(Object.entries(input).map(([k, v]) => [k, v ?? old[k]]).filter(([, v]) => v !== undefined)) : old;
  return Object.keys(next).length ? encryptJson(next) : null;
}

const own = async (userId: string, id: string) => {
  const [m] = await db().select().from(monitors).where(and(eq(monitors.id, id), eq(monitors.userId, userId)));
  if (!m) throw notFound("Monitor");
  return m;
};

async function pause(tx: Tx, userId: string, ids: string[]) {
  const r = await tx.update(monitors).set({
    status: "PAUSED", statusChangedAt: new Date(), nextCheckAt: null, leaseToken: null, leaseUntil: null, accountedAt: null,
    consecutiveFailures: 0, consecutiveSuccesses: 0, firstFailureAt: null, firstSuccessAt: null,
  }).where(and(eq(monitors.userId, userId), inArray(monitors.id, ids), sql`${monitors.status} <> 'PAUSED'`)).returning({ id: monitors.id });
  if (!r.length) return 0;
  const closed = await tx.update(incidents).set({ resolvedAt: new Date() })
    .where(and(inArray(incidents.monitorId, r.map((x) => x.id)), isNull(incidents.resolvedAt))).returning({ id: incidents.id });
  if (closed.length) await tx.insert(incidentEvents).values(closed.map((i) => ({ incidentId: i.id, kind: "closed" as const, message: "Closed because monitoring was paused" })));
  return r.length;
}
const resume = async (tx: Tx, userId: string, ids: string[]) =>
  (await tx.update(monitors).set({ status: "PENDING", statusChangedAt: new Date(), nextCheckAt: new Date() })
    .where(and(eq(monitors.userId, userId), inArray(monitors.id, ids), eq(monitors.status, "PAUSED"))).returning({ id: monitors.id })).length;

/** Saving a monitor triggers a check straight away. Without a limit, repeated edits would make a port scanner. */
const changeLimit = (c: Context, userId: string) => limit(c, `change:${userId}`, 30, 60);

const rangeOf = (v?: string): Range => (v && v in RANGES ? (v as Range) : "24h");

export const monitorRoutes = new Hono<AppEnv>()
  .use(requireUser)
  .get("/", async (c) => {
    const list = await db().select().from(monitors).where(eq(monitors.userId, c.get("user").id)).orderBy(monitors.name);
    const ids = list.map((m) => m.id);
    const [up, ticks] = await Promise.all([uptimeMany(ids), recentTicks(ids)]);
    return c.json(list.map((m) => ({ ...view(m), uptime: up.get(m.id) ?? null, ticks: ticks.get(m.id) ?? [] })));
  })
  .post("/", async (c) => {
    const user = c.get("user");
    await changeLimit(c, user.id);
    const { headers, channelIds, ...b } = await body(c, withTarget);
    if ((await db().$count(monitors, eq(monitors.userId, user.id))) >= env().MAX_MONITORS_PER_USER) throw fail(422, `You can have up to ${env().MAX_MONITORS_PER_USER} monitors`);
    const chosen = await ownChannels(user.id, channelIds ?? []);
    const m = await transaction(async (tx) => {
      const [m] = await tx.insert(monitors).values({ ...b, userId: user.id, headersEnc: mergeHeaders(headers, null, true) }).returning();
      if (chosen.length) await tx.insert(monitorChannels).values(chosen.map((channelId) => ({ monitorId: m.id, channelId })));
      return m;
    });
    return c.json(view(m), 201);
  })
  /** Tries a configuration without saving it. */
  .post("/test", async (c) => {
    await limit(c, `trial:${c.get("user").id}`, 10, 60);
    const raw = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const b = parse(withTarget, { name: "Test", ...raw });
    const saved = z.uuid().safeParse(raw.id).success ? await own(c.get("user").id, String(raw.id)) : null;
    const r = await runCheck({ ...b, timeoutMs: Math.min(b.timeoutMs, 20_000), headersEnc: mergeHeaders(b.headers, saved?.headersEnc ?? null, saved ? c.get("via") === "session" && sameSite(saved, b) : true) });
    return c.json(r);
  })
  .post("/bulk", async (c) => {
    const userId = c.get("user").id;
    const b = await body(c, z.object({ action: z.enum(["pause", "resume", "delete", "group", "tag"]), ids: z.array(z.uuid()).min(1).max(500), value: z.string().trim().max(60).optional() }));
    const ids = await ownMonitors(userId, b.ids);
    const mine = and(eq(monitors.userId, userId), inArray(monitors.id, ids));
    await transaction(async (tx) => {
      if (b.action === "pause") await pause(tx, userId, ids);
      else if (b.action === "resume") await resume(tx, userId, ids);
      else if (b.action === "delete") await tx.delete(monitors).where(mine);
      else if (b.action === "group") await tx.update(monitors).set({ groupName: b.value || null }).where(mine);
      else if (b.value) await tx.update(monitors).set({ tags: sql`array_append(${monitors.tags}, ${b.value.slice(0, 30)}::text)` }).where(and(mine, sql`not (${b.value.slice(0, 30)} = any(${monitors.tags})) and cardinality(${monitors.tags}) < 10`));
    });
    return c.json({ ok: true, count: ids.length });
  })
  .get("/:id", async (c) => {
    const m = await own(c.get("user").id, uuid(c));
    const [uptime, ssl, chosen, recent, daily, windows] = await Promise.all([
      uptimeFor(m.id), db().select().from(sslCertificates).where(eq(sslCertificates.monitorId, m.id)),
      db().select({ id: monitorChannels.channelId }).from(monitorChannels).where(eq(monitorChannels.monitorId, m.id)),
      db().select().from(incidents).where(eq(incidents.monitorId, m.id)).orderBy(desc(incidents.startedAt)).limit(50),
      dailyUptime([m.id], 90),
      db().select({ id: maintenanceWindows.id, title: maintenanceWindows.title, startsAt: maintenanceWindows.startsAt, endsAt: maintenanceWindows.endsAt }).from(maintenanceWindows)
        .innerJoin(maintenanceMonitors, eq(maintenanceMonitors.windowId, maintenanceWindows.id)).where(eq(maintenanceMonitors.monitorId, m.id)).orderBy(desc(maintenanceWindows.startsAt)).limit(50),
    ]);
    return c.json({ ...view(m), uptime, ssl: ssl[0] ?? null, channelIds: chosen.map((x) => x.id), incidents: recent, daily, maintenance: windows });
  })
  .get("/:id/series", async (c) => {
    const m = await own(c.get("user").id, uuid(c));
    const range = rangeOf(c.req.query("range"));
    const [points, summary] = await Promise.all([responseSeries(m.id, range), responseSummary(m.id, range)]);
    return c.json({ range, points, summary });
  })
  .get("/:id/checks", async (c) => {
    const m = await own(c.get("user").id, uuid(c));
    const before = Number(c.req.query("before")) || null;
    const list = await db().select().from(checks).where(and(eq(checks.monitorId, m.id), before ? lt(checks.id, before) : undefined, c.req.query("failed") === "true" ? eq(checks.ok, false) : undefined))
      .orderBy(desc(checks.checkedAt)).limit(50);
    return c.json({ checks: list, next: list.length === 50 ? list[49].id : null });
  })
  .get("/:id/export.csv", async (c) => {
    const m = await own(c.get("user").id, uuid(c));
    const list = await db().select().from(checks).where(eq(checks.monitorId, m.id)).orderBy(desc(checks.checkedAt)).limit(50_000);
    return csvResponse(c, "checks", csv(list, ["checkedAt", "ok", "status", "httpStatus", "responseMs", "errorCode", "errorMessage", "ip", "region"]));
  })
  .patch("/:id", async (c) => {
    const userId = c.get("user").id;
    await changeLimit(c, userId);
    const m = await own(userId, uuid(c));
    const raw = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const current = Object.fromEntries(Object.keys(fields.shape).filter((k) => k in m).map((k) => [k, m[k as keyof Monitor]]));
    const { headers, channelIds, ...b } = parse(withTarget, { ...current, ...raw });
    const chosen = channelIds && (await ownChannels(userId, channelIds));
    const updated = await transaction(async (tx) => {
      const [u] = await tx.update(monitors).set({
        ...b, headersEnc: mergeHeaders(headers, m.headersEnc, sameSite(m, b) && (c.get("via") === "session" || !changesRequest(m, b))),
        // Check again right away with the new settings, and discard any check still using the old ones.
        ...(m.status === "PAUSED" ? {} : { nextCheckAt: sql`case when ${monitors.status} = 'PAUSED' then null else now() end`, leaseToken: null, leaseUntil: null }),
      }).where(and(eq(monitors.id, m.id), eq(monitors.userId, userId))).returning();
      if (m.target !== b.target) await tx.delete(sslCertificates).where(eq(sslCertificates.monitorId, m.id));
      if (chosen) {
        await tx.delete(monitorChannels).where(eq(monitorChannels.monitorId, m.id));
        if (chosen.length) await tx.insert(monitorChannels).values(chosen.map((channelId) => ({ monitorId: m.id, channelId })));
      }
      return u;
    });
    return c.json(view(updated));
  })
  .delete("/:id", async (c) => { const m = await own(c.get("user").id, uuid(c)); await db().delete(monitors).where(eq(monitors.id, m.id)); return c.json({ ok: true }); })
  .post("/:id/pause", async (c) => { const m = await own(c.get("user").id, uuid(c)); await transaction((tx) => pause(tx, m.userId, [m.id])); return c.json({ ok: true }); })
  .post("/:id/resume", async (c) => { const m = await own(c.get("user").id, uuid(c)); await transaction((tx) => resume(tx, m.userId, [m.id])); return c.json({ ok: true }); })
  .post("/:id/check", async (c) => {
    const m = await own(c.get("user").id, uuid(c));
    if (m.status === "PAUSED") throw fail(409, "Resume this monitor before checking it");
    await limit(c, `check:${m.id}`, 6, 60);
    await db().update(monitors).set({ nextCheckAt: new Date() }).where(and(eq(monitors.id, m.id), sql`${monitors.status} <> 'PAUSED'`));
    return c.json({ ok: true });
  });

/** An API key can't see saved headers, so it mustn't be able to spend them on a different request or read the reply through an assertion. */
const changesRequest = (m: Monitor, b: Partial<Monitor>) =>
  (["target", "method", "body", "followRedirects", "verifyTls", "jsonAssertions", "keyword", "keywordAbsent"] as const).some((k) => k in b && JSON.stringify(b[k] ?? null) !== JSON.stringify(m[k] ?? null));

/** Saved credentials are only reused for the same site, so editing the address can't leak them elsewhere. */
function sameSite(a: { type: string; target: string }, b: { type: string; target: string }) {
  try { return a.type === "http" && b.type === "http" && new URL(a.target).origin === new URL(b.target).origin; } catch { return false; }
}

export const overviewRoute = new Hono<AppEnv>().use(requireUser).get("/", async (c) => {
  const userId = c.get("user").id;
  const [summary, counts] = await Promise.all([accountSummary(userId),
    db().select({ status: monitors.status, n: sql<number>`count(*)::int` }).from(monitors).where(eq(monitors.userId, userId)).groupBy(monitors.status)]);
  const [grid, gaps] = await Promise.all([dayGrid(userId), recentGaps(1)]);
  const [activity, active] = await Promise.all([
    db().execute(sql`select c.id, m.id "monitorId", m.name, c.checked_at at, c.ok, c.status, c.http_status "httpStatus", c.response_ms "responseMs", c.error_message error
      from monitors m cross join lateral (select * from checks where monitor_id = m.id order by checked_at desc limit 12) c
      where m.user_id = ${userId} order by c.checked_at desc limit 12`).then((r) => r.rows),
    db().select({ id: incidents.id, name: monitors.name, monitorId: monitors.id, startedAt: incidents.startedAt, reason: incidents.reason }).from(incidents)
      .innerJoin(monitors, eq(monitors.id, incidents.monitorId)).where(and(eq(incidents.userId, userId), isNull(incidents.resolvedAt))).orderBy(desc(incidents.startedAt)),
  ]);
  const by = Object.fromEntries(counts.map((x) => [x.status, x.n]));
  return c.json({ total: counts.reduce((a, x) => a + x.n, 0), counts: by, ...summary, activity, active, grid, gaps });
});
