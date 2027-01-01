import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { runCheck, statusMatches, failedAssertion, type CheckConfig } from "../src/server/engine/checker";
import { safeRequest } from "../src/server/engine/http";
import { assertHostAllowed, isPublicIp, resolvePublic, setResolverForTests } from "../src/server/engine/ssrf";
import { decide, type Rules, type State } from "../src/server/engine/state";
import { smsText } from "../src/server/notify/templates";
import { configure } from "./helpers";
import { startSimulator, startTlsSite } from "./simulator";

let sim: Awaited<ReturnType<typeof startSimulator>>, other: typeof sim, tls: Awaited<ReturnType<typeof startTlsSite>>;
beforeAll(async () => {
  [sim, other, tls] = await Promise.all([startSimulator(), startSimulator(), startTlsSite(5)]);
  configure({ UNSAFE_TEST_ALLOW_HOSTS: [sim, other, tls].map((s) => `127.0.0.1:${s.port}`).join(",") });
});
afterAll(async () => { setResolverForTests(); await Promise.all([sim.close(), other.close(), tls.close()]); });

const cfg = (o: Partial<CheckConfig>): CheckConfig => ({
  type: "http", target: `${sim.url}/ok`, timeoutMs: 2000, method: "GET", headersEnc: null, body: null, expectedStatus: "200-299", keyword: null, keywordAbsent: false,
  jsonAssertions: [], followRedirects: true, verifyTls: true, dnsRecordType: "A", dnsExpected: null, ...o,
});

describe("checks", () => {
  it("passes a healthy site and measures each phase", async () => {
    const r = await runCheck(cfg({}));
    expect(r).toMatchObject({ ok: true, httpStatus: 200, ip: "127.0.0.1" });
    expect(r.responseMs).toBeGreaterThanOrEqual(0);
    expect(Object.keys(r.timings!)).toEqual(expect.arrayContaining(["dns", "connect", "firstByte", "download"]));
  });
  it.each([["500", 500], ["404", 404]])("reports HTTP %s", async (path, status) => {
    expect(await runCheck(cfg({ target: `${sim.url}/${path}` }))).toMatchObject({ ok: false, httpStatus: status, errorCode: "HTTP_STATUS" });
  });
  it("accepts an unusual status when it's expected", async () => {
    expect((await runCheck(cfg({ target: `${sim.url}/404`, expectedStatus: "200-299, 404" }))).ok).toBe(true);
    expect(statusMatches("200-299,301", 301)).toBe(true);
    expect(statusMatches("200-299,301", 302)).toBe(false);
  });
  it("measures slow responses", async () => {
    const r = await runCheck(cfg({ target: `${sim.url}/slow?ms=300` }));
    expect(r.ok).toBe(true);
    expect(r.responseMs).toBeGreaterThanOrEqual(290);
  });
  it("times out a server that never answers", async () => {
    const t = Date.now();
    expect(await runCheck(cfg({ target: `${sim.url}/timeout`, timeoutMs: 1000 }))).toMatchObject({ ok: false, errorCode: "TIMEOUT" });
    expect(Date.now() - t).toBeLessThan(1800);
  });
  it("names dropped and refused connections", async () => {
    expect((await runCheck(cfg({ target: `${sim.url}/reset` }))).errorCode).toBe("CONNECTION_RESET");
    configure({ UNSAFE_TEST_ALLOW_HOSTS: `127.0.0.1:1,${[sim, other, tls].map((s) => `127.0.0.1:${s.port}`).join(",")}` });
    expect((await runCheck(cfg({ target: "http://127.0.0.1:1/" }))).errorCode).toBe("CONNECTION_REFUSED");
  });
  it("reports DNS failures", async () => {
    setResolverForTests(async () => { throw Object.assign(new Error("x"), { code: "ENOTFOUND" }); });
    expect((await runCheck(cfg({ target: "http://nope.example.com/" }))).errorCode).toBe("DNS_FAILURE");
    setResolverForTests();
  });
  it("checks keywords and JSON", async () => {
    expect((await runCheck(cfg({ keyword: "Welcome" }))).ok).toBe(true);
    expect((await runCheck(cfg({ keyword: "Goodbye" }))).errorCode).toBe("KEYWORD");
    expect((await runCheck(cfg({ keyword: "Welcome", keywordAbsent: true }))).errorCode).toBe("KEYWORD");
    const json = (a: CheckConfig["jsonAssertions"]) => runCheck(cfg({ target: `${sim.url}/json`, jsonAssertions: a }));
    expect((await json([{ path: "status", op: "eq", value: "healthy" }, { path: "queue.depth", op: "lt", value: "10" }, { path: "nodes[1]", op: "eq", value: "b" }])).ok).toBe(true);
    expect((await json([{ path: "queue.depth", op: "gt", value: "10" }])).errorMessage).toContain("got 7");
    expect(failedAssertion({}, { path: "__proto__.x", op: "exists" })).not.toBeNull();
  });
  it("follows redirects, stops loops, and can refuse them", async () => {
    expect((await runCheck(cfg({ target: `${sim.url}/redirect` }))).redirects).toEqual([`${sim.url}/ok`]);
    expect((await runCheck(cfg({ target: `${sim.url}/loop` }))).errorCode).toBe("TOO_MANY_REDIRECTS");
    expect((await runCheck(cfg({ target: `${sim.url}/redirect`, followRedirects: false }))).httpStatus).toBe(302);
  });
  it("doesn't forward custom headers to a different site", async () => {
    await safeRequest(`${sim.url}/redirect?to=${encodeURIComponent(`${other.url}/ok`)}`, { headers: { authorization: "Bearer secret" }, timeoutMs: 2000, maxRedirects: 3 });
    expect(sim.seen.at(-1)!.headers.authorization).toBe("Bearer secret");
    expect(other.seen.at(-1)!.headers.authorization).toBeUndefined();
  });
  it("checks TCP ports", async () => {
    expect(await runCheck(cfg({ type: "tcp", target: `127.0.0.1:${sim.port}` }))).toMatchObject({ ok: true });
  });
  it("reads the certificate, and sends nothing to an untrusted server", async () => {
    const bad = await runCheck(cfg({ target: tls.url }));
    expect(bad).toMatchObject({ ok: false, errorCode: "SSL_INVALID" });
    expect(bad.cert!.trusted).toBe(false);
    expect(tls.requests()).toBe(0);
    const ok = await runCheck(cfg({ target: tls.url, verifyTls: false }));
    expect(ok.ok).toBe(true);
    expect(Math.round((+ok.cert!.validTo - Date.now()) / 86_400_000)).toBe(5);
  });
});

describe("SSRF protection", () => {
  it.each(["127.0.0.1", "10.0.0.5", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "198.18.0.1", "::1", "::", "fe80::1",
    "fd00:ec2::254", "::ffff:127.0.0.1", "::ffff:a00:1", "64:ff9b::7f00:1", "2002:7f00:1::", "2001:0:4136::1", "not-an-ip"])("refuses %s", (ip) => expect(isPublicIp(ip)).toBe(false));
  it.each(["1.1.1.1", "93.184.216.34", "2606:4700:4700::1111"])("allows %s", (ip) => expect(isPublicIp(ip)).toBe(true));
  it.each(["http://localhost/", "http://2130706433/", "http://0x7f.1/", "http://0177.0.0.1/", "http://[::1]/", "http://[::ffff:169.254.169.254]/", "http://metadata.google.internal/", "http://router.local/", "http://intranet/", "http://1.1.1.1:25/"])
    ("refuses the address %s", (u) => { const x = new URL(u); expect(() => assertHostAllowed(x.hostname, Number(x.port) || 80)).toThrow(); });
  it("refuses a public name that resolves to a private address", async () => {
    setResolverForTests(async () => [{ address: "93.184.216.34", family: 4 }, { address: "10.0.0.1", family: 4 }]);
    await expect(resolvePublic("mixed.example.com", 80)).rejects.toThrow(/private/);
    setResolverForTests(async () => [{ address: "169.254.169.254", family: 4 }]);
    expect((await runCheck(cfg({ target: "http://rebind.example.com/latest/meta-data" }))).errorCode).toBe("BLOCKED_TARGET");
    setResolverForTests();
  });
  it("resolves a name once per connection, so the answer can't change after it's checked", async () => {
    let calls = 0;
    setResolverForTests(async () => (++calls === 1 ? [{ address: "192.0.2.1", family: 4 }] : [{ address: "127.0.0.1", family: 4 }]));
    await runCheck(cfg({ target: "http://rebind.example.com/", timeoutMs: 1000 }));
    expect(calls).toBe(1);
    setResolverForTests();
  });
  it("re-checks every redirect", async () => {
    for (const to of ["http://169.254.169.254/latest", "http://localhost:9/", "http://[::1]/"])
      expect((await runCheck(cfg({ target: `${sim.url}/redirect?to=${encodeURIComponent(to)}` }))).errorCode).toBe("BLOCKED_TARGET");
    expect((await runCheck(cfg({ target: `${sim.url}/redirect?to=${encodeURIComponent("file:///etc/passwd")}` }))).errorCode).toBe("BAD_REDIRECT");
  });
});

describe("up/down decisions", () => {
  const rules: Rules = { failureThreshold: 3, recoveryThreshold: 2, intervalSeconds: 300, retryIntervalSeconds: 30, degradedMs: 1000 };
  const fresh: State = { status: "UP", consecutiveFailures: 0, consecutiveSuccesses: 5, firstFailureAt: null, firstSuccessAt: null };
  const at = (s: number) => new Date(1_700_000_000_000 + s * 1000);
  const step = (s: State, ok: boolean, t: number, incidentOpen = false, inMaintenance = false, responseMs = 100) => decide(s, rules, { ok, responseMs, at: at(t), incidentOpen, inMaintenance });

  it("waits for the threshold, retrying faster, and dates the outage from the first failure", () => {
    const a = step(fresh, false, 0), b = step(a, false, 30), c = step(b, false, 60);
    expect([a.outcome, b.outcome, c.outcome]).toEqual(["unconfirmed", "unconfirmed", "opened"]);
    expect([a.status, c.status]).toEqual(["UP", "DOWN"]);
    expect(a.nextCheckSeconds).toBe(30);
    expect(c.firstFailureAt).toEqual(at(0));
  });
  it("ignores a single blip", () => { const a = step(fresh, false, 0); expect(step(a, true, 30)).toMatchObject({ outcome: "up", status: "UP", consecutiveFailures: 0 }); });
  it("needs consecutive successes to recover", () => {
    const down: State = { ...fresh, status: "DOWN", consecutiveFailures: 3, consecutiveSuccesses: 0 };
    const a = step(down, true, 0, true);
    expect(a).toMatchObject({ outcome: "recovering", status: "DOWN" });
    expect(step(a, true, 30, true)).toMatchObject({ outcome: "resolved", status: "UP", firstSuccessAt: at(0) });
    expect(step(a, false, 30, true).outcome).toBe("still_down");
  });
  it("marks slow sites degraded", () => expect(step(fresh, true, 0, false, false, 1500).status).toBe("DEGRADED"));
  it("never opens an incident during maintenance", () => expect(step({ ...fresh, consecutiveFailures: 9 }, false, 0, false, true)).toMatchObject({ status: "MAINTENANCE", outcome: "maintenance", consecutiveFailures: 0 }));
});

it("writes SMS messages in the agreed format", () => {
  const p = { monitorName: "Example", target: "https://example.com/", at: "" };
  expect(smsText({ ...p, kind: "down", httpStatus: 503 })).toBe("ALERT: Your website example.com is DOWN. HTTP 503 detected. Check your monitoring dashboard for details.");
  expect(smsText({ ...p, kind: "recovery", downtimeSeconds: 720 })).toBe("RECOVERED: example.com is back ONLINE. Total downtime: 12 minutes.");
});
