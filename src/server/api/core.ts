import { and, eq, inArray, sql } from "drizzle-orm";
import type { Context, MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import { HTTPException } from "hono/http-exception";
import ipaddr from "ipaddr.js";
import { z } from "zod";
import { cookieName, userFromSession } from "../auth";
import { sha256 } from "../crypto";
import { db } from "../db";
import { apiKeys, channels, monitors, users, type User } from "../db/schema";
import { env } from "../env";
import { rateLimit } from "../ratelimit";

export type AppEnv = { Variables: { user: User; via: "session" | "key"; scope: "read" | "write" } };
export type Ctx = Context<AppEnv>;

export const fail = (status: 400 | 401 | 403 | 404 | 409 | 422 | 429 | 502, message: string) => new HTTPException(status, { message });
export const notFound = (what: string) => fail(404, `${what} not found`);

/** The address our own proxy saw. Values further left in the header are client-supplied. */
export function clientIp(c: Context) {
  const hops = env().TRUSTED_PROXY_HOPS;
  const chain = (c.req.header("x-forwarded-for") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const raw = (hops > 0 && chain[chain.length - hops]) || "";
  if (!ipaddr.isValid(raw)) return "direct";
  const ip = ipaddr.process(raw);
  // One IPv6 customer gets a whole /64, so limits must treat it as one address.
  return ip.kind() === "ipv6" ? `${(ip as ipaddr.IPv6).parts.slice(0, 4).map((p) => p.toString(16)).join(":")}::/64` : ip.toString();
}

export async function limit(c: Context, key: string, max: number, seconds: number) {
  const wait = await rateLimit(key, max, seconds);
  if (wait) { c.header("Retry-After", String(wait)); throw fail(429, `Too many attempts. Try again in ${wait < 90 ? `${wait} seconds` : `${Math.ceil(wait / 60)} minutes`}.`); }
}

const BEARER = /^Bearer (\S+)$/;

/** Accepts a browser session or `Authorization: Bearer upk_…`. */
export const requireUser: MiddlewareHandler<AppEnv> = async (c, next) => {
  const bearer = c.req.header("authorization")?.match(BEARER)?.[1];
  if (bearer) {
    const [r] = await db().select({ key: apiKeys, user: users }).from(apiKeys).innerJoin(users, eq(users.id, apiKeys.userId)).where(eq(apiKeys.keyHash, sha256(bearer)));
    if (!r) { await limit(c, `badkey:${clientIp(c)}`, 30, 300); throw fail(401, "Invalid API key"); }
    await limit(c, `key:${r.key.id}`, 120, 60);
    if (r.key.scope === "read" && !["GET", "HEAD"].includes(c.req.method)) throw fail(403, "This API key is read-only");
    if (!r.key.lastUsedAt || Date.now() - +r.key.lastUsedAt > 60_000) await db().update(apiKeys).set({ lastUsedAt: new Date() }).where(eq(apiKeys.id, r.key.id));
    c.set("user", r.user); c.set("via", "key"); c.set("scope", r.key.scope);
  } else {
    const user = await userFromSession(getCookie(c, cookieName()));
    if (!user) throw fail(401, "Sign in to continue");
    await limit(c, `user:${user.id}`, 600, 60);
    c.set("user", user); c.set("via", "session"); c.set("scope", "write");
  }
  await next();
};

/** Account, key and channel management can't be done with an API key: a leaked key must not be able to escalate. */
export const sessionOnly: MiddlewareHandler<AppEnv> = async (c, next) => {
  if (c.get("via") !== "session") throw fail(403, "This can only be done from the dashboard");
  await next();
};

/** Cookie-authenticated writes must come from our own pages. Backs up SameSite=Lax. */
export const csrf: MiddlewareHandler = async (c, next) => {
  const write = !["GET", "HEAD", "OPTIONS"].includes(c.req.method);
  if (write && !c.req.path.startsWith("/api/v1/hooks/") && !BEARER.test(c.req.header("authorization") ?? "")) {
    if (c.req.header("origin") !== new URL(env().APP_URL).origin) throw fail(403, "Request blocked: it didn't come from this site. Check that APP_URL matches the address you're using.");
  }
  await next();
};

export async function body<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
  let raw: unknown;
  try { raw = await c.req.json(); } catch { raw = {}; }
  return parse(schema, raw);
}
export function parse<T extends z.ZodType>(schema: T, raw: unknown): z.infer<T> {
  const r = schema.safeParse(raw);
  if (r.success) return r.data;
  const issue = r.error.issues[0];
  const field = issue.path.join(".");
  throw new HTTPException(422, { res: Response.json({ error: issue.message, field, issues: r.error.issues.map((i) => ({ field: i.path.join("."), message: i.message })) }, { status: 422 }) });
}

export const uuid = (c: Context, name = "id") => {
  const v = c.req.param(name);
  if (!v || !z.uuid().safeParse(v).success) throw notFound("Item");
  return v;
};

/** Every id a client sends is checked against its owner before use. */
export async function ownMonitors(userId: string, ids: string[]) {
  const unique = [...new Set(ids)];
  if (!unique.length) return [];
  const r = await db().select({ id: monitors.id }).from(monitors).where(and(eq(monitors.userId, userId), inArray(monitors.id, unique)));
  if (r.length !== unique.length) throw fail(422, "One of those monitors doesn't exist");
  return unique;
}
export async function ownChannels(userId: string, ids: string[]) {
  const unique = [...new Set(ids)];
  if (!unique.length) return [];
  const r = await db().select({ id: channels.id }).from(channels).where(and(eq(channels.userId, userId), inArray(channels.id, unique)));
  if (r.length !== unique.length) throw fail(422, "One of those channels doesn't exist");
  return unique;
}

/** Quotes cells and defuses spreadsheet formulas. */
export function csv(rows: Record<string, unknown>[], columns: string[]) {
  const cell = (v: unknown) => {
    let s = v === null || v === undefined ? "" : v instanceof Date ? v.toISOString() : String(v);
    if (/^[=+\-@\t\r]/.test(s) && isNaN(Number(s))) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  return [columns.join(","), ...rows.map((r) => columns.map((k) => cell(r[k])).join(","))].join("\r\n");
}
export const csvResponse = (c: Context, name: string, text: string) =>
  c.body(text, 200, { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${name}.csv"` });
export { sql };
