import { execSync } from "node:child_process";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { encryptJson } from "../src/server/crypto";
import { closeDb, db, pool } from "../src/server/db";
import { checks, incidents, monitoringGaps, monitors } from "../src/server/db/schema";
import { resetConnectivityForTests } from "../src/server/engine/connectivity";
import * as http from "../src/server/engine/http";
import { claimDue, recordResult } from "../src/server/engine/record";
import { sendToChannel } from "../src/server/notify/providers";
import { checkOne, noteGap, startWorker } from "../src/server/worker";
import { client, configure, dueNow, signUp, wipe } from "./helpers";
import { testDbUrl } from "./setup";
import { startSimulator } from "./simulator";

let sim: Awaited<ReturnType<typeof startSimulator>>;
beforeAll(async () => { sim = await startSimulator(); });
beforeEach(async () => { configure({ UNSAFE_TEST_ALLOW_HOSTS: `127.0.0.1:${sim.port}` }); await wipe(); await db().execute(sql`truncate monitoring_gaps`); sim.setMode("ok"); });
afterAll(async () => { vi.restoreAllMocks(); await closeDb(); await sim.close(); });
type Call = ReturnType<typeof client>;
const add = async (call: Call, o = {}) => (await call("POST", "/monitors", { name: "Site", target: `${sim.url}/site`, failureThreshold: 1, degradedMs: null, ...o })).data.id as string;

describe("database exposure", () => {
  it("has row-level security on every table", async () => {
    const r = await db().execute(sql`select relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relkind = 'r' and not c.relrowsecurity`);
    expect(r.rows).toEqual([]);
  });
  it("gives Supabase's public role nothing, even if access were granted back", async () => {
    await signUp("secret@example.com");
    const c = await pool().connect();
    try {
      await c.query("begin; set local role anon");
      await expect(c.query("select * from users")).rejects.toThrow(/permission denied/);
      await c.query("rollback; begin; grant select on users to anon; set local role anon");
      expect((await c.query("select * from users")).rows).toEqual([]);
    } finally { await c.query("rollback"); c.release(); }
  });
  it("lets two copies migrate at the same moment", async () => {
    await db().execute(sql`drop database if exists uptime_race`); await db().execute(sql`create database uptime_race`);
    const url = testDbUrl.replace("uptime_test", "uptime_race"), run = `DATABASE_URL=${url} APP_URL=http://x.example APP_SECRET=${"x".repeat(40)} LOG_LEVEL=error npx tsx src/worker/migrate.ts`;
    expect(() => execSync(`(${run}) & a=$!; (${run}) & b=$!; wait $a && wait $b`, { shell: "/bin/bash" })).not.toThrow();
    await db().execute(sql`drop database uptime_race with (force)`);
  });
});

describe("abuse limits", () => {
  it("stops a monitor being edited over and over to scan ports", async () => {
    const { call } = await signUp();
    const id = await add(call);
    let last = 0;
    for (let i = 0; i < 31; i++) last = (await call("PATCH", `/monitors/${id}`, { type: "tcp", target: `example.com:${8000 + i}` })).status;
    expect(last).toBe(429);
  });
  it("treats a made-up Authorization header as a browser request, which must come from this site", async () => {
    const { call } = await signUp();
    expect((await call("POST", "/monitors", {}, { authorization: "Basic abc", origin: "https://evil.example" })).status).toBe(403);
  });
});

describe("sessions", () => {
  it("lists your devices and logs the others out", async () => {
    const { call, email } = await signUp();
    const other = client();
    await other("POST", "/auth/login", { email, password: "correct horse battery" }, { "user-agent": "Other phone" });
    const list = (await call("GET", "/account/sessions")).data;
    expect(list).toHaveLength(2);
    expect(list.filter((s: { current: boolean }) => s.current)).toHaveLength(1);
    expect(JSON.stringify(list)).not.toMatch(/tokenHash/);
    expect((await call("DELETE", "/account/sessions")).data.count).toBe(1);
    expect((await other("GET", "/account")).status).toBe(401);
    expect((await call("GET", "/account")).status).toBe(200);
  });
});

describe("when the trouble is on our side", () => {
  it("doesn't blame a site for our own lost connection, then does once the connection is fine", async () => {
    const { call } = await signUp();
    await add(call, { target: `${sim.url}/reset` });
    const nowhere = "http://127.0.0.1:9/";
    configure({ UNSAFE_TEST_ALLOW_HOSTS: `127.0.0.1:${sim.port}`, CONNECTIVITY_CHECK_URLS: nowhere }); resetConnectivityForTests();
    await dueNow();
    expect(await checkOne((await claimDue(1))[0])).toBeNull();
    expect([await db().$count(checks), await db().$count(incidents)]).toEqual([0, 0]);
    configure({ UNSAFE_TEST_ALLOW_HOSTS: `127.0.0.1:${sim.port}`, CONNECTIVITY_CHECK_URLS: `${nowhere},${sim.url}/ok` }); resetConnectivityForTests();
    await dueNow();
    expect(await checkOne((await claimDue(1))[0])).toMatchObject({ outcome: "opened" });
  });
  it("still trusts an HTTP error, which proves the connection works", async () => {
    const { call } = await signUp();
    await add(call, { target: `${sim.url}/500` });
    configure({ UNSAFE_TEST_ALLOW_HOSTS: `127.0.0.1:${sim.port}`, CONNECTIVITY_CHECK_URLS: "http://127.0.0.1:9/" }); resetConnectivityForTests();
    await dueNow();
    expect(await checkOne((await claimDue(1))[0])).toMatchObject({ outcome: "opened" });
  });
  it("records how long nobody was watching, and shows it", async () => {
    const { call } = await signUp();
    await db().execute(sql`insert into worker_heartbeats (worker_id, region, started_at, last_beat_at) values ('old', 'x', now() - interval '2 hours', now() - interval '42 minutes')`);
    const w = startWorker();
    await expect.poll(() => db().$count(monitoringGaps)).toBe(1);
    await w.stop();
    const g = (await call("GET", "/overview")).data.gaps[0];
    expect(Math.round((+new Date(g.endedAt) - +new Date(g.startedAt)) / 60_000)).toBe(42);
    expect((await call("GET", "/account/system")).data.gaps).toHaveLength(1);
    await noteGap(new Date()); // a quick restart isn't a gap
    expect(await db().$count(monitoringGaps)).toBe(1);
  });
  it("doesn't call it a gap when checks were still running", async () => {
    const { call } = await signUp(); await add(call);
    await db().execute(sql`insert into worker_heartbeats (worker_id, region, started_at, last_beat_at, last_tick_at) values ('old', 'r', now(), now() - interval '2 hours', now())`);
    await db().execute(sql`update monitors set last_checked_at = now() - interval '30 seconds'`);
    await noteGap(new Date()); expect(await db().$count(monitoringGaps)).toBe(0);
  });
  it("knows how many proxies Render has", async () => {
    vi.resetModules(); vi.stubEnv("RENDER", "true"); vi.stubEnv("TRUSTED_PROXY_HOPS", "");
    expect((await import("../src/server/env")).env().TRUSTED_PROXY_HOPS).toBe(3); vi.unstubAllEnvs(); vi.resetModules();
  });
});

describe("the 24-hour grid", () => {
  it("puts each check in the right half hour", async () => {
    const { call } = await signUp();
    const id = await add(call);
    await db().execute(sql`insert into checks (monitor_id, checked_at, ok, status, response_ms) values (${id}, now() - interval '5 minutes', true, 'UP', 100), (${id}, now() - interval '6 minutes', false, 'DOWN', null), (${id}, now() - interval '23 hours 50 minutes', true, 'UP', 50), (${id}, now() - interval '25 hours', true, 'UP', 50)`);
    const g = (await call("GET", "/overview")).data.grid[id];
    expect(g).toHaveLength(48);
    expect(g[47]).toMatchObject({ n: 2, failed: 1, ms: 100 });
    expect(g[0]).toMatchObject({ n: 1, failed: 0 });
    expect(g.filter(Boolean)).toHaveLength(2);
  });
});

describe("uptime maths, against a second opinion", () => {
  it("matches the incident log over 20 random histories", async () => {
    let seed = 7;
    const rand = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    for (let run = 0; run < 20; run++) {
      await wipe();
      const { call } = await signUp();
      const failureThreshold = 1 + Math.floor(rand() * 3), recoveryThreshold = 1 + Math.floor(rand() * 2);
      const id = await add(call, { failureThreshold, recoveryThreshold });
      let t = Date.now() - 86_400_000, down = false, first = 0, lastAt = 0;
      for (let i = 0; i < 40; i++) {
        if (rand() < 0.2) down = !down;
        await dueNow();
        const [m] = await claimDue(1), at = Math.round(t / 1000) * 1000;
        first ||= at; lastAt = at;
        await recordResult(m.id, m.leaseToken!, { ok: !down, at: new Date(at), responseMs: down ? null : 50, errorMessage: "x" });
        t += (30 + Math.floor(rand() * 270)) * 1000;
      }
      const [m] = await db().select().from(monitors), settled = +m.accountedAt!;
      const s = (await db().execute(sql`select sum(up_seconds)::int up, sum(down_seconds)::int down from check_rollups where monitor_id = ${id}`)).rows[0] as { up: number; down: number };
      const expectedDown = (await db().select().from(incidents)).reduce((a, i) => a + (Math.min(settled, +(i.resolvedAt ?? settled)) - +i.startedAt) / 1000, 0);
      expect(s.down, `run ${run}`).toBe(expectedDown);
      expect(s.up + s.down, `run ${run}`).toBe((settled - first) / 1000); // no second lost or counted twice
      expect(settled).toBeLessThanOrEqual(lastAt);
    }
  }, 60_000);
});

describe("message formats", () => {
  const alert = { kind: "down" as const, monitorName: "Shop <b>&</b>", target: "https://shop.example/", at: new Date().toISOString(), reason: "HTTP 503 received", httpStatus: 503, incidentId: "i1", monitorId: "m1" };
  const spy = (r: object) => vi.spyOn(http, "safeRequest").mockReset().mockResolvedValue({ headers: {}, ...r } as never);
  it("Telegram: posts to the bot API and never leaks the token in an error", async () => {
    const botToken = "123456:" + "A".repeat(35), cfg = { type: "telegram" as const, configEnc: encryptJson({ botToken, chatId: "42" }) };
    const ok = spy({ status: 200, body: '{"ok":true,"result":{"message_id":7}}' });
    expect(await sendToChannel(cfg, alert, "d", "UTC")).toBe("7");
    expect(ok.mock.calls[0][0]).toBe(`https://api.telegram.org/bot${botToken}/sendMessage`);
    expect(JSON.parse(ok.mock.calls[0][1].body!)).toMatchObject({ chat_id: "42", text: expect.stringContaining("Down: Shop <b>&</b> (HTTP 503)") });
    spy({ status: 401, body: `{"ok":false,"description":"Unauthorized ${botToken}"}` });
    await expect(sendToChannel(cfg, alert, "d", "UTC")).rejects.toSatisfy((e: Error) => /Unauthorized/.test(e.message) && !e.message.includes(botToken));
  });
  it("Slack: escapes names so they can't add links or mentions", async () => {
    const s = spy({ status: 200, body: "ok" });
    await sendToChannel({ type: "slack", configEnc: encryptJson({ url: "https://hooks.slack.com/services/x" }) }, { ...alert, monitorName: "<!channel>" }, "d", "UTC");
    expect(s.mock.calls[0][1].body).toContain("&lt;!channel&gt;");
    expect(s.mock.calls[0][1].body).not.toContain("<!channel>");
  });
});
