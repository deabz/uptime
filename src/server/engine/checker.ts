import { Resolver as DnsResolver } from "node:dns/promises";
import { decryptJson } from "../crypto";
import type { CheckTimings, JsonAssertion, Monitor } from "../db/schema";
import { CheckError, describeError, safeRequest, tcpProbe, withDeadline, type CertInfo } from "./http";

export type CheckResult = {
  ok: boolean; at: Date; responseMs: number | null; httpStatus?: number; errorCode?: string; errorMessage?: string;
  ip?: string; timings?: CheckTimings; redirects?: string[]; cert?: CertInfo;
};

export type CheckConfig = Pick<Monitor,
  "type" | "target" | "timeoutMs" | "method" | "headersEnc" | "body" | "expectedStatus" | "keyword" | "keywordAbsent" |
  "jsonAssertions" | "followRedirects" | "verifyTls" | "dnsRecordType" | "dnsExpected">;

/** "200-299,301" */
export function statusMatches(expected: string, status: number) {
  return expected.split(",").some((part) => {
    const [a, b] = part.trim().split("-").map(Number);
    return status >= a && status <= (b ?? a);
  });
}

/** Reads `a.b[0].c`. Own properties only. */
export function readPath(data: unknown, path: string): unknown {
  return path.replace(/^\$\.?/, "").split(/[.[\]]+/).filter(Boolean).reduce<unknown>(
    (v, k) => (v !== null && typeof v === "object" && Object.hasOwn(v, k) ? (v as Record<string, unknown>)[k] : undefined), data);
}

export function failedAssertion(data: unknown, a: JsonAssertion): string | null {
  const v = readPath(data, a.path);
  const text = typeof v === "string" ? v : JSON.stringify(v);
  const pass = {
    exists: () => v !== undefined,
    eq: () => text === a.value,
    neq: () => text !== a.value,
    contains: () => Array.isArray(v) ? v.some((x) => String(x) === a.value) : (text ?? "").includes(a.value ?? ""),
    gt: () => Number(v) > Number(a.value),
    lt: () => Number(v) < Number(a.value),
  }[a.op]();
  const words = { exists: "to exist", eq: `to equal ${a.value}`, neq: `not to equal ${a.value}`, contains: `to contain ${a.value}`, gt: `to be above ${a.value}`, lt: `to be below ${a.value}` };
  return pass ? null : `Expected ${a.path} ${words[a.op]}, got ${(text ?? "nothing").slice(0, 80)}`;
}

async function httpCheck(m: CheckConfig): Promise<Omit<CheckResult, "at">> {
  const r = await safeRequest(m.target, {
    method: m.method, headers: m.headersEnc ? decryptJson(m.headersEnc) : undefined, body: m.body ?? undefined,
    timeoutMs: m.timeoutMs, maxRedirects: m.followRedirects ? 5 : 0, verifyTls: m.verifyTls,
  });
  const base = { responseMs: r.totalMs, httpStatus: r.status, ip: r.ip, timings: r.timings, redirects: r.redirects, cert: r.cert };
  const fail = (errorCode: string, errorMessage: string) => ({ ...base, ok: false, errorCode, errorMessage });

  if (!statusMatches(m.expectedStatus, r.status)) return fail("HTTP_STATUS", `HTTP ${r.status} received, expected ${m.expectedStatus}`);
  if (m.keyword && r.body.includes(m.keyword) === m.keywordAbsent)
    return fail("KEYWORD", m.keywordAbsent ? `Response contains "${m.keyword}"` : `Response doesn't contain "${m.keyword}"`);
  if (m.jsonAssertions.length) {
    let data: unknown;
    try { data = JSON.parse(r.body); } catch { return fail("JSON_INVALID", "Response isn't valid JSON"); }
    for (const a of m.jsonAssertions) {
      const why = failedAssertion(data, a);
      if (why) return fail("JSON_ASSERTION", why);
    }
  }
  return { ...base, ok: true };
}

async function dnsCheck(m: CheckConfig): Promise<Omit<CheckResult, "at">> {
  const started = performance.now();
  const records = await withDeadline(m.timeoutMs, async () => {
    const found = await new DnsResolver({ timeout: m.timeoutMs, tries: 1 }).resolve(m.target, m.dnsRecordType);
    return (Array.isArray(found) ? found : [found]).map((x: unknown) =>
      Array.isArray(x) ? x.join("") : typeof x === "object" && x ? String((x as { exchange?: string }).exchange ?? JSON.stringify(x)) : String(x));
  });
  const responseMs = Math.round(performance.now() - started);
  const ok = !m.dnsExpected || records.some((x) => x.toLowerCase() === m.dnsExpected!.toLowerCase());
  return ok ? { ok, responseMs, timings: { dns: responseMs } }
    : { ok, responseMs, errorCode: "DNS_MISMATCH", errorMessage: `${m.dnsRecordType} record is ${records.join(", ").slice(0, 150)}, expected ${m.dnsExpected}` };
}

/** Postgres refuses NUL in text and half an emoji in JSON. */
const clean = <T extends string | undefined>(s: T) => s?.replace(/\0|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, "\ufffd") as T;
export async function runCheck(m: CheckConfig): Promise<CheckResult> {
  const r = await run(m), c = r.cert;
  return { ...r, errorMessage: clean(r.errorMessage), cert: c && { ...c, subject: clean(c.subject), issuer: clean(c.issuer), altNames: clean(c.altNames) } };
}

/** Runs one check. Never throws: every failure becomes a result. */
async function run(m: CheckConfig): Promise<CheckResult> {
  const at = new Date();
  try {
    if (m.type === "dns") return { at, ...(await dnsCheck(m)) };
    if (m.type === "tcp") {
      const i = m.target.lastIndexOf(":");
      const r = await tcpProbe(m.target.slice(0, i), Number(m.target.slice(i + 1)), m.timeoutMs);
      return { at, ok: true, responseMs: r.totalMs, ip: r.ip, timings: r.timings };
    }
    return { at, ...(await httpCheck(m)) };
  } catch (err) {
    const e: CheckError = describeError(err);
    return { at, ok: false, responseMs: null, errorCode: e.code, errorMessage: e.message, cert: e.cert };
  }
}
