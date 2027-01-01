import { eq, sql } from "drizzle-orm";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { closeDb, db } from "../src/server/db";
import { checks, deliveries, incidents, monitors } from "../src/server/db/schema";
import { claimDue, recordResult } from "../src/server/engine/record";
import { runCheck } from "../src/server/engine/checker";
import { dispatchDue } from "../src/server/notify/dispatch";
import { startWorker } from "../src/server/worker";
import { log } from "../src/server/log";
import { publicStatus } from "../src/server/status";
import { client, configure, dueNow, providers, signUp, wipe } from "./helpers";
import { startProviderStub, startSimulator } from "./simulator";

let sim: Awaited<ReturnType<typeof startSimulator>>, stub: Awaited<ReturnType<typeof startProviderStub>>, odd: http.Server, oddUrl: string;
let oddBody = "{}"; const seen: string[] = [];
const allow = () => `127.0.0.1:${sim.port},127.0.0.1:${stub.port},127.0.0.1:${(odd.address() as AddressInfo).port},localhost:${sim.port}`;
beforeAll(async () => {
  sim = await startSimulator(); stub = await startProviderStub();
  odd = http.createServer((q, s) => { seen.push(`${q.method} ${q.url} ${q.headers.authorization ?? ""}`); if (q.url === "/hang") return; s.end(oddBody); });
  await new Promise<void>((r) => odd.listen(0, "127.0.0.1", r)); oddUrl = `http://127.0.0.1:${(odd.address() as AddressInfo).port}`;
});
beforeEach(async () => { configure({ ...providers(stub.url), UNSAFE_TEST_ALLOW_HOSTS: allow() }); await wipe(); stub.reset(); sim.setMode("ok"); });
afterAll(async () => { await closeDb(); await sim.close(); await stub.close(); odd.closeAllConnections(); odd.close(); });
const add = async (call: ReturnType<typeof client>, o = {}) => { const r = await call("POST", "/monitors", { name: "S", target: `${sim.url}/site`, failureThreshold: 1, degradedMs: null, ...o }); expect(r.status, JSON.stringify(r.data)).toBe(201); return r.data.id as string; };
const verifyAll = () => db().execute(sql`update channels set verified_at = now()`);

it.each([["a NUL", '{"v":"a\\u0000b"}'], ["split emoji at 80", JSON.stringify({ v: "a".repeat(79) + "😀" })], ["lone surrogate", '{"v":"\\ud800"}']])("records an outage whose response contains %s", async (_, b) => {
  const { call } = await signUp(); await verifyAll(); oddBody = b;
  await add(call, { target: oddUrl + "/", jsonAssertions: [{ path: "v", op: "eq", value: "ok" }] });
  await dueNow(); const [m] = await claimDue(1); const r = await runCheck(m);
  expect(r.ok).toBe(false); await recordResult(m.id, m.leaseToken!, r);
  expect([await db().$count(incidents), await db().$count(checks)]).toEqual([1, 1]); expect(await db().$count(deliveries)).toBeGreaterThan(0);
});

it("one account's hanging sites don't delay another's checks", async () => {
  configure({ ...providers(stub.url), UNSAFE_TEST_ALLOW_HOSTS: allow(), CHECK_CONCURRENCY: "5" });
  const a = await signUp(), b = await signUp();
  for (let i = 0; i < 25; i++) await add(a.call, { target: oddUrl + "/hang", timeoutMs: 1000, failureThreshold: 10, retryIntervalSeconds: 10 });
  const v = await add(b.call); const t = Date.now(); const w = startWorker();
  await expect.poll(() => db().$count(checks, eq(checks.monitorId, v)), { timeout: 2000, interval: 50 }).toBe(1);
  expect(Date.now() - t).toBeLessThan(2000); await w.stop();
}, 40_000);

it("one account's slow webhooks don't delay another's alerts", async () => {
  const a = await signUp(), b = await signUp(); await verifyAll();
  await db().execute(sql`delete from channels where user_id = ${a.user.id}`);
  for (let i = 0; i < 25; i++) { const r = await a.call("POST", "/channels", { type: "webhook", name: "w", config: { url: oddUrl + "/hang" } }); expect(r.status).toBe(201); }
  await add(a.call, { target: `${sim.url}/500` }); await add(a.call, { target: `${sim.url}/500` }); await dueNow();
  for (const m of await claimDue(10)) await recordResult(m.id, m.leaseToken!, { ok: false, at: new Date(), responseMs: null, errorMessage: "x" });
  await add(b.call, { target: `${sim.url}/500` }); await dueNow();
  for (const m of await claimDue(10)) await recordResult(m.id, m.leaseToken!, { ok: false, at: new Date(), responseMs: null, errorMessage: "x" });
  stub.reset(); await dispatchDue();
  expect(stub.emails()).toHaveLength(1);
}, 90_000);

it("alert emails stop at the daily limit", async () => {
  const { call } = await signUp(); configure({ ...providers(stub.url), UNSAFE_TEST_ALLOW_HOSTS: allow(), EMAIL_DAILY_LIMIT_PER_USER: "15" }); await verifyAll(); const id = await add(call); stub.reset(); let t = Date.now() - 3600_000;
  for (let i = 0; i < 60; i++) { await dueNow(); const [m] = await claimDue(1); await recordResult(id, m.leaseToken!, { ok: i % 2 === 1, at: new Date(t += 60_000), responseMs: 1, errorMessage: "x" }); while (await dispatchDue()); }
  expect(stub.emails()).toHaveLength(15); expect(await db().$count(deliveries, eq(deliveries.status, "failed"))).toBe(45);
}, 60_000);

it("texts need a confirmed email and stop at the server's daily limit", async () => {
  configure({ ...providers(stub.url), UNSAFE_TEST_ALLOW_HOSTS: allow(), SMS_DAILY_LIMIT_TOTAL: "3" });
  const { call } = await signUp(); const sms = (n: number) => call("POST", "/channels", { type: "sms", name: "s", config: { phone: `+44770090000${n}` } });
  expect((await sms(0)).status).toBe(403); expect(stub.sms()).toHaveLength(0);
  await db().execute(sql`update users set email_verified_at = now()`);
  for (let i = 0; i < 4; i++) expect((await sms(i)).data.codeSent).toBe(i < 3);
  expect(stub.sms()).toHaveLength(3);
});

it("a password reset removes API keys", async () => {
  const { call, email } = await signUp(); const key = (await call("POST", "/keys", { name: "k", scope: "write" })).data.key;
  stub.reset(); await client()("POST", "/auth/forgot", { email }); await expect.poll(() => stub.emails().length).toBe(1);
  const token = stub.emails()[0].text.match(/token=([\w-]+)/)![1];
  expect((await client()("POST", "/auth/reset", { token, password: "a brand new password" })).status).toBe(200);
  expect((await call("GET", "/monitors")).status).toBe(401); expect((await client(key)("GET", "/monitors")).status).toBe(401);
  const back = client(); await back("POST", "/auth/login", { email, password: "a brand new password" });
  const k2 = (await back("POST", "/keys", { name: "k", scope: "write" })).data.key; expect((await client(k2)("GET", "/monitors")).status).toBe(200);
  expect((await back("POST", "/account/password", { current: "a brand new password", password: "yet another password" })).status).toBe(200);
  expect((await client(k2)("GET", "/monitors")).status).toBe(401); expect((await back("GET", "/monitors")).status).toBe(200);
});

it("login limits follow the client's own address, and treat an IPv6 network as one", async () => {
  configure({ ...providers(stub.url), TRUSTED_PROXY_HOPS: "3" });
  const { email } = await signUp(); const from = (ip: string) => ({ "x-forwarded-for": `6.6.6.6, ${ip}, 172.71.0.1, 10.214.1.2` }), login = (e: string, p: string, ip: string) => client()("POST", "/auth/login", { email: e, password: p }, from(ip));
  for (let i = 0; i < 31; i++) expect((await login(`nobody${i}@example.com`, "x", `198.51.100.${i}`)).status).toBe(401);
  expect((await login(email, "correct horse battery", "81.2.69.142")).status).toBe(200);
  let blocked = 0; for (let i = 0; i < 20; i++) if ((await login(email, "no", `2001:db8:1:1::${i.toString(16)}`)).status === 429) blocked++;
  expect(blocked).toBe(12);
});

it("database errors never log emails or password hashes", async () => {
  const spy = vi.spyOn(log, "error"); const r = await client()("POST", "/auth/register", { name: "a\u0000b", email: "private@example.com", password: "correct horse battery" });
  const line = JSON.stringify(spy.mock.calls); expect(r.status).toBe(500); expect(line).not.toContain("private@example.com"); expect(line).not.toContain("argon2"); spy.mockRestore();
});

const play = async (id: string, t0: number, s: number, ok: boolean) => { await dueNow(); const [m] = await claimDue(1); return recordResult(id, m.leaseToken!, { ok, at: new Date(t0 + s * 1000), responseMs: ok ? 1 : null, errorMessage: ok ? undefined : "down" }); };
const sums = async () => (await db().execute(sql`select sum(up_seconds)::int up, sum(down_seconds)::int down, sum(maintenance_seconds)::int maint from check_rollups`)).rows[0];
it("downtime just before planned maintenance counts as downtime", async () => {
  const { call } = await signUp(); const id = await add(call, { intervalSeconds: 3600 }); const t0 = Math.floor(Date.now() / 1000) * 1000 - 20_000_000;
  await play(id, t0, 0, true); await play(id, t0, 10, false);
  const w = (await call("POST", "/maintenance", { title: "w", startsAt: new Date(Date.now() - 1000), endsAt: new Date(Date.now() + 1e6), monitorIds: [id] })).data.id;
  await db().execute(sql`update maintenance_windows set starts_at = ${new Date(t0 + 3600_000).toISOString()}, ends_at = ${new Date(t0 + 9000_000).toISOString()} where id = ${w}`);
  await play(id, t0, 3610, false); expect(await sums()).toMatchObject({ up: 10, down: 3590, maint: 10 });
});
it("a slow confirmation is still counted in full", async () => {
  const { call } = await signUp(); const id = await add(call, { intervalSeconds: 60, timeoutMs: 60000, retryIntervalSeconds: 10, failureThreshold: 10 }); const t0 = Math.floor(Date.now() / 1000) * 1000 - 10_000_000;
  await play(id, t0, 0, true); for (let i = 1; i <= 10; i++) await play(id, t0, i * 60, false);
  expect(await sums()).toMatchObject({ up: 60, down: 540 });
});
it("a failure from before the server slept doesn't count towards an outage", async () => {
  const { call } = await signUp(); const id = await add(call, { failureThreshold: 2 }); const t0 = Math.floor(Date.now() / 1000) * 1000 - 40_000_000;
  await play(id, t0, 0, true); await play(id, t0, 300, false); await play(id, t0, 36300, false);
  expect(await db().$count(incidents)).toBe(0); await play(id, t0, 36330, false);
  const [i] = await db().select().from(incidents); expect((+i.startedAt - t0) / 1000).toBe(36300);
});

it("an API key can't spend saved credentials on another request", async () => {
  const { call } = await signUp(); oddBody = '{"secret":"customer-data"}';
  const id = await add(call, { target: oddUrl + "/health", headers: { Authorization: "Bearer hunter2" } });
  const k = client((await call("POST", "/keys", { name: "k", scope: "write" })).data.key); seen.length = 0;
  await k("POST", "/monitors/test", { id, target: oddUrl + "/users/1", method: "DELETE", type: "http", headers: { Authorization: null }, jsonAssertions: [{ path: "secret", op: "eq", value: "" }] });
  expect(seen).toEqual(["DELETE /users/1 "]);
  const auth = async () => (await call("GET", `/monitors/${id}`)).data.headerNames;
  await k("PATCH", `/monitors/${id}`, { name: "renamed" }); expect(await auth()).toEqual(["Authorization"]);
  await k("PATCH", `/monitors/${id}`, { target: oddUrl + "/users/1" }); expect(await auth()).toEqual([]);
});

it("pausing during an edit really stops the checks", async () => {
  const { call } = await signUp(); const id = await add(call); let n = 0;
  for (let i = 0; i < 5; i++) {
    await Promise.all([call("PATCH", `/monitors/${id}`, { name: "n" + i }), call("POST", `/monitors/${id}/pause`)]);
    const [m] = await db().select().from(monitors); if (m.status === "PAUSED" && m.nextCheckAt) n++;
    await call("POST", `/monitors/${id}/resume`);
  }
  expect(n).toBe(0);
});

it("pausing publishes nothing on the status page", async () => {
  const { call } = await signUp(); const id = await add(call, { target: `${sim.url}/500` }); await dueNow(); await play(id, Date.now(), 0, false);
  await call("POST", "/status-pages", { title: "p", slug: "ppp", monitorIds: [id] }); await call("POST", `/monitors/${id}/pause`);
  expect((await publicStatus("ppp"))!.incidents[0].resolution).toBeNull();
});
