import { createHmac } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closeDb, db } from "../src/server/db";
import { channels, checks, deliveries, incidents, monitors, users } from "../src/server/db/schema";
import { claimDue, recordResult } from "../src/server/engine/record";
import { dispatchDue, MAX_ATTEMPTS } from "../src/server/notify/dispatch";
import { housekeeping, runDueOnce, startWorker, workerHealth } from "../src/server/worker";
import { api } from "../src/server/api";
import { publicStatus } from "../src/server/status";
import { client, configure, dueNow, ORIGIN, providers, signUp, wipe } from "./helpers";
import { startProviderStub, startSimulator, startTlsSite } from "./simulator";

let sim: Awaited<ReturnType<typeof startSimulator>>, stub: Awaited<ReturnType<typeof startProviderStub>>;
const base = () => ({ ...providers(stub.url), UNSAFE_TEST_ALLOW_HOSTS: `127.0.0.1:${sim.port},127.0.0.1:${stub.port}` });
beforeAll(async () => { sim = await startSimulator(); stub = await startProviderStub(); });
beforeEach(async () => { configure(base()); await wipe(); stub.reset(); sim.setMode("ok"); });
afterAll(async () => { await closeDb(); await sim.close(); await stub.close(); });

const tokenIn = (text: string) => text.match(/token=([\w-]+)/)![1];
const codeIn = (text: string) => text.match(/\b(\d{6})\b/)![1];
type Call = ReturnType<typeof client>;
const addMonitor = async (call: Call, o = {}) => {
  const r = await call("POST", "/monitors", { name: "Site", target: `${sim.url}/site`, failureThreshold: 2, degradedMs: null, ...o });
  expect(r.status, JSON.stringify(r.data)).toBe(201);
  return r.data.id as string;
};
const confirmEmails = () => db().execute(sql`update users set email_verified_at = now()`); // needed before texts
const addChannel = async (call: Call, type: "email" | "sms", config: object) => {
  if (type === "sms") await confirmEmails();
  const r = await call("POST", "/channels", { type, name: type, config });
  expect(r.data.codeSent).toBe(true);
  const code = codeIn(type === "email" ? stub.emails().at(-1)!.subject : stub.sms().at(-1)!.Body);
  expect((await call("POST", `/channels/${r.data.id}/verify`, { code })).status).toBe(200);
  return r.data.id as string;
};
const tick = async () => { await dueNow(); return runDueOnce(); };
const drain = async () => { while (await dispatchDue()); };

describe("accounts", () => {
  it("registers, signs out, signs in", async () => {
    const { call, email } = await signUp();
    expect((await call("GET", "/account")).data.email).toBe(email);
    await call("POST", "/auth/logout");
    expect((await call("GET", "/account")).status).toBe(401);
    expect((await call("POST", "/auth/login", { email, password: "wrong password" })).status).toBe(401);
    expect((await call("POST", "/auth/login", { email: email.toUpperCase(), password: "correct horse battery" })).status).toBe(200);
    expect((await call("GET", "/account")).status).toBe(200);
  });
  it("stores an Argon2id hash and protects the cookie", async () => {
    const r = await client()("POST", "/auth/register", { name: "A", email: "a@example.com", password: "correct horse battery" });
    expect(r.headers.get("set-cookie")).toMatch(/HttpOnly.*SameSite=Lax/i);
    const [u] = await db().select().from(users);
    expect(u.passwordHash).toMatch(/^\$argon2id\$/);
  });
  it("rejects weak passwords and duplicate emails", async () => {
    await signUp("a@example.com");
    expect((await client()("POST", "/auth/register", { name: "A", email: "b@example.com", password: "short" })).status).toBe(422);
    expect((await client()("POST", "/auth/register", { name: "A", email: "A@example.com", password: "correct horse battery" })).status).toBe(409);
  });
  it("verifies email once, which also turns on the account's alert channel", async () => {
    const { call } = await signUp();
    const token = tokenIn(stub.emails()[0].text);
    expect((await call("POST", "/auth/verify", { token })).status).toBe(200);
    expect((await call("POST", "/auth/verify", { token })).status).toBe(400);
    expect((await call("GET", "/channels")).data[0].verified).toBe(true);
  });
  it("confirms the account when its own address is confirmed by code, but not for another address", async () => {
    const { call, email } = await signUp();
    await addChannel(call, "email", { email: "someone-else@example.com" });
    expect((await call("GET", "/account")).data.emailVerified).toBe(false);
    await addChannel(call, "email", { email });
    expect((await call("GET", "/account")).data.emailVerified).toBe(true);
  });
  it("resets a password, ending every session, without revealing who has an account", async () => {
    const { call, email } = await signUp();
    stub.reset();
    const known = await client()("POST", "/auth/forgot", { email }), unknown = await client()("POST", "/auth/forgot", { email: "nobody@example.com" });
    expect(known.data).toEqual(unknown.data);
    await expect.poll(() => stub.emails().length).toBe(1);
    const token = tokenIn(stub.emails()[0].text);
    expect((await client()("POST", "/auth/reset", { token, password: "a brand new password" })).status).toBe(200);
    expect((await call("GET", "/account")).status).toBe(401);
    expect((await client()("POST", "/auth/reset", { token, password: "again again again" })).status).toBe(400);
    expect((await call("POST", "/auth/login", { email, password: "a brand new password" })).status).toBe(200);
  });
  it("limits password guessing", async () => {
    const { email } = await signUp();
    const codes = [];
    for (let i = 0; i < 10; i++) codes.push((await client()("POST", "/auth/login", { email, password: "nope" })).status);
    expect(codes.slice(0, 8).every((s) => s === 401)).toBe(true);
    expect(codes.at(-1)).toBe(429);
  });
  it("blocks cross-site writes", async () => {
    const { call } = await signUp();
    expect((await call("POST", "/monitors", {}, { origin: "https://evil.example" })).status).toBe(403);
  });
  it("changes password and deletes the account with everything in it", async () => {
    const { call } = await signUp();
    await addMonitor(call);
    expect((await call("POST", "/account/password", { current: "wrong", password: "another password" })).status).toBe(400);
    expect((await call("POST", "/account/password", { current: "correct horse battery", password: "another password" })).status).toBe(200);
    expect((await call("DELETE", "/account", { password: "another password" })).status).toBe(200);
    expect(await db().$count(monitors)).toBe(0);
  });
});

describe("monitors", () => {
  it("creates with a 5-minute default, edits, pauses, resumes, deletes", async () => {
    const { call } = await signUp();
    const id = await addMonitor(call);
    expect((await call("GET", `/monitors/${id}`)).data).toMatchObject({ intervalSeconds: 300, status: "PENDING" });
    expect((await call("PATCH", `/monitors/${id}`, { name: "Renamed", intervalSeconds: 60 })).data).toMatchObject({ name: "Renamed", intervalSeconds: 60, failureThreshold: 2 });
    await call("POST", `/monitors/${id}/pause`);
    await dueNow();
    expect(await runDueOnce()).toHaveLength(0);
    await call("POST", `/monitors/${id}/resume`);
    expect(await runDueOnce()).toHaveLength(1);
    expect((await call("DELETE", `/monitors/${id}`)).status).toBe(200);
    expect((await call("GET", `/monitors/${id}`)).status).toBe(404);
  });
  it("adds https:// and refuses internal addresses", async () => {
    const { call } = await signUp();
    expect((await call("POST", "/monitors", { name: "x", target: "example.com" })).data.target).toBe("https://example.com/");
    for (const target of ["http://localhost", "http://10.0.0.1", "http://169.254.169.254/latest/meta-data", "http://2130706433", "ftp://example.com", "http://user:pw@example.com"])
      expect((await call("POST", "/monitors", { name: "x", target })).status, target).toBe(422);
    expect((await call("POST", "/monitors", { name: "x", type: "tcp", target: "192.168.0.1:22" })).status).toBe(422);
  });
  it("keeps header values secret, and drops them if the site changes", async () => {
    const { call } = await signUp();
    const id = await addMonitor(call, { target: `${sim.url}/ok`, headers: { Authorization: "Bearer hunter2" } });
    const r = await call("GET", `/monitors/${id}`);
    expect(r.data.headerNames).toEqual(["Authorization"]);
    expect(JSON.stringify(r.data)).not.toContain("hunter2");
    await tick();
    expect(sim.seen.at(-1)!.headers.authorization).toBe("Bearer hunter2");
    await call("PATCH", `/monitors/${id}`, { headers: { Authorization: null } });
    expect((await call("GET", `/monitors/${id}`)).data.headerNames).toEqual(["Authorization"]);
    await call("PATCH", `/monitors/${id}`, { target: "https://attacker.example.com/", headers: { Authorization: null } });
    expect((await call("GET", `/monitors/${id}`)).data.headerNames).toEqual([]);
  });
  it("applies bulk actions", async () => {
    const { call } = await signUp();
    const ids = [await addMonitor(call), await addMonitor(call)];
    await call("POST", "/monitors/bulk", { action: "tag", ids, value: "prod" });
    await call("POST", "/monitors/bulk", { action: "group", ids, value: "Shop" });
    await call("POST", "/monitors/bulk", { action: "pause", ids });
    for (const m of (await call("GET", "/monitors")).data) expect(m).toMatchObject({ tags: ["prod"], groupName: "Shop", status: "PAUSED" });
  });
});

describe("data isolation", () => {
  it("hides everything one user owns from another", async () => {
    const a = await signUp(), b = await signUp();
    const monitor = await addMonitor(a.call);
    const channel = (await a.call("GET", "/channels")).data[0].id;
    sim.setMode("500"); await tick(); await tick();
    const incident = (await a.call("GET", "/incidents")).data.incidents[0].id;
    const window = (await a.call("POST", "/maintenance", { title: "w", startsAt: new Date(), endsAt: new Date(Date.now() + 1e6), monitorIds: [monitor] })).data.id;
    const page = (await a.call("POST", "/status-pages", { title: "p", slug: "a-page", monitorIds: [monitor] })).data.id;
    const key = (await a.call("POST", "/keys", { name: "k" })).data.id;

    for (const p of [`/monitors/${monitor}`, `/monitors/${monitor}/checks`, `/monitors/${monitor}/series`, `/monitors/${monitor}/export.csv`, `/incidents/${incident}`])
      expect((await b.call("GET", p)).status, p).toBe(404);
    const writes: [string, string, unknown?][] = [
      ["PATCH", `/monitors/${monitor}`, { name: "x" }], ["DELETE", `/monitors/${monitor}`], ["POST", `/monitors/${monitor}/pause`], ["PATCH", `/incidents/${incident}`, { description: "x" }], ["POST", `/incidents/${incident}/notes`, { message: "x" }],
      ["PATCH", `/channels/${channel}`, { enabled: false }], ["DELETE", `/channels/${channel}`], ["POST", `/channels/${channel}/test`], ["DELETE", `/maintenance/${window}`], ["DELETE", `/status-pages/${page}`], ["DELETE", `/keys/${key}`]];
    for (const [m, p, body] of writes) expect((await b.call(m, p, body)).status, `${m} ${p}`).toBe(404);
    // Borrowing someone else's ids inside your own objects is refused too.
    expect((await b.call("POST", "/status-pages", { title: "p", slug: "b-page", monitorIds: [monitor] })).status).toBe(422);
    expect((await b.call("POST", "/maintenance", { title: "w", startsAt: new Date(), endsAt: new Date(Date.now() + 1e6), monitorIds: [monitor] })).status).toBe(422);
    expect((await b.call("POST", "/monitors", { name: "x", target: "https://example.com", channelIds: [channel] })).status).toBe(422);
    expect((await b.call("POST", "/monitors/bulk", { action: "delete", ids: [monitor] })).status).toBe(422);
    for (const p of ["/monitors", "/maintenance", "/status-pages", "/keys", "/deliveries"]) expect((await b.call("GET", p)).data, p).toEqual([]);
    expect((await b.call("GET", "/overview")).data).toMatchObject({ total: 0, incidentsTotal: 0, activity: [] });
  });
});

describe("downtime and recovery", () => {
  it("runs the whole story: down once, up once, by email and SMS", async () => {
    const { call } = await signUp();
    await addChannel(call, "email", { email: "ops@example.com" });
    await addChannel(call, "sms", { phone: "+44 7700 900123" });
    stub.reset();
    const id = await addMonitor(call, { name: "Shop" });
    await tick();
    expect((await call("GET", `/monitors/${id}`)).data.status).toBe("UP");

    sim.setMode("503");
    await tick(); await drain();
    expect((await call("GET", `/monitors/${id}`)).data.status).toBe("UP"); // one failure proves nothing
    expect(stub.calls).toHaveLength(0);

    await tick(); await drain();
    expect((await call("GET", `/monitors/${id}`)).data.status).toBe("DOWN");
    expect(stub.emails()).toHaveLength(1);
    expect(stub.emails()[0]).toMatchObject({ to: ["ops@example.com"], subject: "Down: Shop (HTTP 503)" });
    for (const s of ["Shop", `${sim.url}/site`, "DOWN", "503", "/incidents/", "/monitors/"]) expect(stub.emails()[0].html).toContain(s);
    expect(stub.sms()[0]).toMatchObject({ To: "+447700900123" });
    expect(stub.sms()[0].Body).toContain("is DOWN. HTTP 503 detected");

    for (let i = 0; i < 4; i++) await tick(); // still down: no more alerts, no second incident
    await drain();
    expect(stub.calls).toHaveLength(2);
    expect(await db().$count(incidents)).toBe(1);

    await db().execute(sql`update incidents set started_at = started_at - interval '12 minutes'`);
    sim.setMode("ok");
    await tick(); await drain();
    expect((await call("GET", `/monitors/${id}`)).data.status).toBe("UP");
    expect(stub.emails()[1].subject).toBe("Recovered: Shop is back online");
    expect(stub.emails()[1].html).toContain("12 minutes");
    expect(stub.sms()[1].Body).toContain("is back ONLINE. Total downtime: 12 minutes.");
    await tick(); await drain();
    expect(stub.calls).toHaveLength(4);

    const [i] = (await call("GET", "/incidents")).data.incidents;
    expect(i.resolvedAt).toBeTruthy();
    const detail = (await call("GET", `/incidents/${i.id}`)).data;
    expect(detail.events.map((e: { kind: string }) => e.kind)).toEqual(expect.arrayContaining(["detected", "confirmed", "alert", "recovered"]));
    expect(detail.deliveries).toHaveLength(4);
    expect(await db().$count(checks)).toBe(9); // every check is stored
  });

  it("respects preferences, unverified channels and per-monitor choices", async () => {
    const { call } = await signUp(); // its own account email is unverified
    const quiet = await addChannel(call, "email", { email: "quiet@example.com" });
    const chosen = await addChannel(call, "email", { email: "chosen@example.com" });
    await call("PATCH", `/channels/${quiet}`, { onDown: false });
    await addMonitor(call, { target: `${sim.url}/500`, failureThreshold: 1 });
    await addMonitor(call, { name: "Picky", target: `${sim.url}/404`, failureThreshold: 1, notifyAll: false, channelIds: [quiet] });
    stub.reset(); await tick(); await drain();
    expect(stub.emails().map((e) => e.to[0])).toEqual(["chosen@example.com"]);
    void chosen;
  });

  it("retries a provider outage, gives up on a rejection, and never claims a failure was sent", async () => {
    const { call } = await signUp();
    await addChannel(call, "email", { email: "ops@example.com" });
    await addChannel(call, "sms", { phone: "+447700900123" });
    await addMonitor(call, { target: `${sim.url}/500`, failureThreshold: 1 });
    await db().delete(channels).where(eq(channels.label, "ops@example.com"));
    await tick();
    stub.reset(); stub.failNext({ status: 503, body: "{}" });
    await dispatchDue();
    let [d] = await db().select().from(deliveries);
    expect(d).toMatchObject({ status: "pending", attempts: 1, sentAt: null });
    expect(+d.nextAttemptAt).toBeGreaterThan(Date.now() + 20_000);
    await db().update(deliveries).set({ nextAttemptAt: new Date(0) });
    stub.failNext({ status: 400, body: JSON.stringify({ message: "The 'To' number is not valid" }) });
    await dispatchDue();
    [d] = await db().select().from(deliveries);
    expect(d).toMatchObject({ status: "failed", attempts: 2, sentAt: null });
    expect(d.lastError).toContain("not valid");
    expect((await call("POST", `/deliveries/${d.id}/retry`)).status).toBe(200);
    await dispatchDue();
    expect((await call("GET", "/deliveries")).data[0].status).toBe("sent");
    expect(MAX_ATTEMPTS).toBe(6);
  });

  it("holds a recovery alert until the down alert ahead of it has gone", async () => {
    const { call } = await signUp();
    await addChannel(call, "email", { email: "ops@example.com" });
    await addMonitor(call, { failureThreshold: 1 });
    stub.reset(); sim.setMode("500"); await tick();
    stub.failNext({ status: 500, body: "{}" }); await dispatchDue();
    sim.setMode("ok"); await tick();
    expect(await dispatchDue()).toBe(0);
    await db().execute(sql`update notification_deliveries set next_attempt_at = now() - interval '1 second'`);
    await drain();
    expect(stub.emails().slice(1).map((e) => e.subject.split(":")[0])).toEqual(["Down", "Recovered"]);
  });

  it("says so plainly when a provider isn't configured", async () => {
    const { call } = await signUp();
    const id = await addChannel(call, "sms", { phone: "+447700900123" });
    configure({ ...base(), TWILIO_AUTH_TOKEN: "" });
    const r = await call("POST", `/channels/${id}/test`);
    expect(r.status).toBe(502);
    expect(r.data.error).toContain("TWILIO_AUTH_TOKEN");
  });

  it("signs webhooks and refuses private webhook addresses", async () => {
    const { call } = await signUp();
    expect((await call("POST", "/channels", { type: "webhook", name: "w", config: { url: "http://169.254.169.254/" } })).status).toBe(422);
    const ch = (await call("POST", "/channels", { type: "webhook", name: "w", config: { url: `${stub.url}/hook` } })).data;
    expect((await call("POST", `/channels/${ch.id}/test`)).status).toBe(200);
    const h = stub.hooks()[0];
    const [, t, v1] = String(h.headers["x-uptime-signature"]).match(/^t=(\d+),v1=(\w+)$/)!;
    expect(v1).toBe(createHmac("sha256", ch.secret).update(`${t}.${h.body}`).digest("hex"));
  });

  it("limits verification guesses", async () => {
    const { call } = await signUp();
    await confirmEmails();
    const ch = (await call("POST", "/channels", { type: "sms", name: "s", config: { phone: "+447700900123" } })).data;
    const right = codeIn(stub.sms()[0].Body), wrong = right === "000000" ? "000001" : "000000";
    for (let i = 0; i < 5; i++) expect((await call("POST", `/channels/${ch.id}/verify`, { code: wrong })).status).toBe(400);
    expect((await call("POST", `/channels/${ch.id}/verify`, { code: right })).status).toBe(400);
  });

  it("only accepts delivery receipts Twilio signed", async () => {
    const { call } = await signUp();
    const id = await addChannel(call, "sms", { phone: "+447700900123" });
    await call("POST", `/channels/${id}/test`);
    const [d] = await db().select().from(deliveries);
    const form = { MessageSid: d.providerId!, MessageStatus: "undelivered", ErrorCode: "30003" };
    const sign = createHmac("sha1", "tok").update(`${ORIGIN}/api/v1/hooks/twilio` + Object.entries(form).sort().flat().join("")).digest("base64");
    const hit = (sig: string) => api.request(`${ORIGIN}/api/v1/hooks/twilio`, { method: "POST", body: new URLSearchParams(form).toString(), headers: { "x-twilio-signature": sig } });
    expect((await hit("forged")).status).toBe(403);
    expect((await hit(sign)).status).toBe(204);
    expect((await call("GET", "/deliveries")).data[0]).toMatchObject({ status: "failed", lastError: expect.stringContaining("30003") });
  });
});

describe("certificates", () => {
  it("records the certificate and warns once per threshold", async () => {
    const tls = await startTlsSite(5);
    configure({ ...base(), UNSAFE_TEST_ALLOW_HOSTS: `127.0.0.1:${tls.port}` });
    const { call } = await signUp();
    await addChannel(call, "email", { email: "ops@example.com" });
    const id = await addMonitor(call, { target: tls.url, verifyTls: false });
    stub.reset(); await tick(); await tick(); await drain();
    expect((await call("GET", `/monitors/${id}`)).data.ssl).toMatchObject({ subject: "localhost", issuer: "Test CA", trusted: false });
    expect(stub.emails().map((e) => e.subject)).toEqual([expect.stringMatching(/^SSL certificate expires in [45] days: Site$/)]);
    await tls.close();
  });
});

describe("maintenance", () => {
  it("keeps quiet during a window and leaves that time out of uptime", async () => {
    const { call } = await signUp();
    await addChannel(call, "email", { email: "ops@example.com" });
    const id = await addMonitor(call, { failureThreshold: 1 });
    await tick();
    const w = (await call("POST", "/maintenance", { title: "Upgrade", startsAt: new Date(Date.now() - 300_000), endsAt: new Date(Date.now() + 3_600_000), monitorIds: [id] })).data;
    await db().execute(sql`update monitors set accounted_at = now() - interval '4 minutes'`);
    stub.reset(); sim.setMode("500"); await tick(); await drain();
    expect((await call("GET", `/monitors/${id}`)).data.status).toBe("MAINTENANCE");
    expect(stub.calls).toHaveLength(0);
    const r = (await db().execute(sql`select sum(down_seconds)::int down, sum(maintenance_seconds)::int maint from check_rollups`)).rows[0];
    expect(r.down).toBe(0);
    expect(Number(r.maint)).toBeGreaterThanOrEqual(239);
    await call("DELETE", `/maintenance/${w.id}`); // end early: normal rules return
    await tick(); await drain();
    expect((await call("GET", `/monitors/${id}`)).data.status).toBe("DOWN");
    expect(stub.emails()).toHaveLength(1);
  });
});

describe("uptime maths", () => {
  it("counts from the first failure to the first success, and skips gaps when the worker was off", async () => {
    const { call } = await signUp();
    const id = await addMonitor(call, { failureThreshold: 2, recoveryThreshold: 1, intervalSeconds: 300 });
    const t0 = Date.now() - 3_000_000;
    const at = async (s: number, ok: boolean) => {
      await dueNow();
      const [m] = await claimDue(1);
      await recordResult(m.id, m.leaseToken!, { ok, at: new Date(t0 + s * 1000), responseMs: ok ? 100 : null, errorMessage: ok ? undefined : "down" });
    };
    await at(0, true); await at(300, true); await at(600, false); await at(630, false); await at(930, false); await at(1230, true);
    const sums = async () => (await db().execute(sql`select sum(up_seconds)::int up, sum(down_seconds)::int down from check_rollups where monitor_id = ${id}`)).rows[0];
    expect(await sums()).toEqual({ up: 600, down: 630 });
    const [i] = await db().select().from(incidents);
    expect((+i.resolvedAt! - +i.startedAt) / 1000).toBe(630);
    await db().update(monitors).set({ accountedAt: new Date(t0 - 10 * 3_600_000) });
    await at(2000, true);
    expect(await sums()).toEqual({ up: 600, down: 630 });
  });
});

describe("scheduler", () => {
  it("never hands the same monitor to two workers", async () => {
    const { call } = await signUp();
    for (let i = 0; i < 12; i++) await addMonitor(call);
    await dueNow();
    const claimed = (await Promise.all([claimDue(5), claimDue(5), claimDue(5), claimDue(5)])).flat().map((m) => m.id);
    expect(claimed).toHaveLength(12);
    expect(new Set(claimed).size).toBe(12);
  });
  it("recovers work from a crashed worker and ignores that worker's late result", async () => {
    const { call } = await signUp();
    await addMonitor(call); await dueNow();
    const [lost] = await claimDue(1);
    expect(await claimDue(1)).toHaveLength(0);
    await db().update(monitors).set({ leaseUntil: new Date(0) });
    const [retaken] = await claimDue(1);
    expect(await recordResult(lost.id, lost.leaseToken!, { ok: false, at: new Date(), responseMs: null })).toBeNull();
    expect(await recordResult(retaken.id, retaken.leaseToken!, { ok: true, at: new Date(), responseMs: 5 })).toMatchObject({ outcome: "up" });
  });
  it("checks on its own with nobody signed in, reports health, and stops cleanly", async () => {
    const { call } = await signUp();
    await addMonitor(call);
    await call("POST", "/auth/logout");
    expect((await workerHealth()).ok).toBe(false);
    const w = startWorker();
    await expect.poll(() => db().$count(checks), { timeout: 8000 }).toBe(1);
    await expect.poll(async () => (await api.request(`${ORIGIN}/api/health`)).status).toBe(200);
    await w.stop();
    expect((await api.request(`${ORIGIN}/api/health`)).status).toBe(503);
  });
  it("survives losing its database connections", async () => {
    const { call } = await signUp();
    const w = startWorker();
    await db().execute(sql`select pg_terminate_backend(pid) from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid()`);
    await new Promise((r) => setTimeout(r, 300));
    await addMonitor(call);
    await expect.poll(() => db().$count(checks), { timeout: 15_000 }).toBe(1);
    await w.stop();
  });
  it("deletes old raw checks but keeps the hourly totals", async () => {
    const { call } = await signUp();
    await addMonitor(call); await tick();
    await db().execute(sql`update checks set checked_at = now() - interval '60 days'`);
    await housekeeping();
    expect(await db().$count(checks)).toBe(0);
    expect((await db().execute(sql`select count(*)::int n from check_rollups`)).rows[0].n).toBe(1);
  });
});

describe("API keys", () => {
  it("authenticates, honours scope, can't reach account settings, and can be revoked", async () => {
    const { call } = await signUp();
    const read = (await call("POST", "/keys", { name: "r" })).data, write = (await call("POST", "/keys", { name: "w", scope: "write" })).data;
    const r = client(read.key), w = client(write.key);
    expect((await r("GET", "/monitors")).status).toBe(200);
    expect((await r("POST", "/monitors", { name: "x", target: "https://example.com" })).status).toBe(403);
    expect((await w("POST", "/monitors", { name: "x", target: "https://example.com" })).status).toBe(201);
    for (const p of ["/keys", "/account", "/channels"]) expect((await w("GET", p)).status, p).toBe(403);
    expect((await client("upk_nope")("GET", "/monitors")).status).toBe(401);
    expect(JSON.stringify((await call("GET", "/keys")).data)).not.toContain(read.key);
    await call("DELETE", `/keys/${read.id}`);
    expect((await r("GET", "/monitors")).status).toBe(401);
  });
  it("limits request rate", async () => {
    const { call } = await signUp();
    const k = client((await call("POST", "/keys", { name: "r" })).data.key);
    let last = 0;
    for (let i = 0; i < 125; i++) last = (await k("GET", "/maintenance")).status;
    expect(last).toBe(429);
  });
});

describe("status pages and analytics", () => {
  it("publishes only safe fields, and nothing when unpublished", async () => {
    const { call } = await signUp();
    const id = await addMonitor(call, { target: `${sim.url}/500`, failureThreshold: 1, name: "Public name" });
    await tick();
    const page = (await call("POST", "/status-pages", { title: "Status", slug: "my-status", monitorIds: [id] })).data;
    expect((await call("POST", "/status-pages", { title: "Status", slug: "my-status" })).status).toBe(409);
    const pub = await publicStatus("my-status");
    expect(pub!.monitors[0]).toMatchObject({ name: "Public name", status: "DOWN" });
    expect(JSON.stringify(pub)).not.toMatch(/127\.0\.0\.1|HTTP 500|userId|@example/);
    await call("PUT", `/status-pages/${page.id}`, { title: "Status", slug: "my-status", published: false, monitorIds: [id] });
    expect(await publicStatus("my-status")).toBeNull();
  });
  it("finds real patterns", async () => {
    const { call, user } = await signUp();
    const id = await addMonitor(call);
    await tick();
    for (let d = 1; d <= 4; d++) await db().execute(sql`insert into incidents (monitor_id, user_id, started_at, confirmed_at, resolved_at, reason)
      values (${id}, ${user.id}, date_trunc('day', now()) - make_interval(days => ${d}) + interval '3 hours', now(), date_trunc('day', now()) - make_interval(days => ${d}) + interval '3 hours 10 minutes', 'HTTP 502')`);
    for (const range of ["24h", "7d", "30d", "90d", "1y"]) {
      expect((await call("GET", `/analytics?range=${range}`)).status).toBe(200);
      expect((await call("GET", `/monitors/${id}/series?range=${range}`)).data.points.length, range).toBeGreaterThan(0);
    }
    const a = (await call("GET", "/analytics?range=30d")).data;
    expect(a).toMatchObject({ incidents: 4, downtimeSeconds: 2400 });
    expect(a.insights.map((i: { title: string }) => i.title)).toEqual(expect.arrayContaining(["Site keeps going down", expect.stringContaining("tends to fail around")]));
  });
  it("defuses formulas in CSV exports", async () => {
    const { call } = await signUp();
    await addMonitor(call, { name: "=HYPERLINK(1)", target: `${sim.url}/500`, failureThreshold: 1 }); await tick();
    expect((await call("GET", "/incidents/export.csv")).data).toContain("'=HYPERLINK(1)");
  });
});
