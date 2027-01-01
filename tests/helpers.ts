import { sql } from "drizzle-orm";
import { api } from "../src/server/api";
import { db } from "../src/server/db";
import { resetEnvForTests } from "../src/server/env";
import { testDbUrl } from "./setup";

export const ORIGIN = "http://localhost:3000";
export function configure(extra: Record<string, string> = {}) {
  Object.assign(process.env, {
    DATABASE_URL: testDbUrl, APP_URL: ORIGIN, APP_SECRET: "test-secret-".repeat(4), LOG_LEVEL: "silent", EMAIL_FROM: "", RESEND_API_KEY: "",
    TWILIO_ACCOUNT_SID: "", TWILIO_AUTH_TOKEN: "", TWILIO_FROM: "", UNSAFE_TEST_ALLOW_HOSTS: "", CONNECTIVITY_CHECK_URLS: "", ...extra,
  });
  resetEnvForTests();
}
export const providers = (base: string) => ({
  EMAIL_FROM: "alerts@example.com", RESEND_API_KEY: "re_test", RESEND_API_BASE: base,
  TWILIO_ACCOUNT_SID: "AC1", TWILIO_AUTH_TOKEN: "tok", TWILIO_FROM: "+15005550006", TWILIO_API_BASE: base,
});

/** A browser-like client that keeps its session cookie. */
export function client(token?: string) {
  let cookie = "";
  return async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await api.request(`${ORIGIN}/api/v1${path}`, {
      method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : { origin: ORIGIN, cookie }), ...headers },
    });
    const set = res.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0];
    const text = await res.text();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let data: any = text; try { data = JSON.parse(text); } catch {}
    return { status: res.status, data, headers: res.headers };
  };
}

export async function wipe() {
  await db().execute(sql`truncate users, rate_limits, worker_heartbeats cascade`);
}
let n = 0;
export async function signUp(email = `user${++n}@example.com`) {
  const call = client();
  const r = await call("POST", "/auth/register", { name: "Test User", email, password: "correct horse battery" });
  if (r.status !== 201) throw new Error(`sign-up failed: ${JSON.stringify(r.data)}`);
  return { call, email, user: r.data.user };
}
export const dueNow = () => db().execute(sql`update monitors set next_check_at = now() - interval '1 second' where status <> 'PAUSED'`);
