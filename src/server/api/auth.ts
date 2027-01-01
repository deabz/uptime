import { and, desc, eq, gt, ne, sql } from "drizzle-orm";
import { Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { BRAND } from "../../lib/brand";
import { checkPassword, consumeToken, cookieName, createSession, hashPassword, issueToken, SESSION_DAYS } from "../auth";
import { encryptJson, randomToken, sha256 } from "../crypto";
import { db, transaction } from "../db";
import { apiKeys, channels, sessions, users, type User } from "../db/schema";
import { emailConfigured, env, pushConfigured, smsConfigured } from "../env";
import { log } from "../log";
import { recentGaps, version, workerHealth } from "../worker";
import { sendEmail } from "../notify/providers";
import { accountEmail } from "../notify/templates";
import { body, clientIp, fail, limit, notFound, requireUser, sessionOnly, uuid, type AppEnv, type Ctx } from "./core";

const email = z.email("Enter a valid email address").max(254).transform((s) => s.toLowerCase());
const password = z.string().min(10, "Use at least 10 characters").max(200);
const timezone = z.string().refine((t) => { try { new Intl.DateTimeFormat("en", { timeZone: t }); return true; } catch { return false; } }, "Unknown time zone");

const startSession = async (c: Ctx, userId: string) =>
  setCookie(c, cookieName(), await createSession(userId, c.req.header("user-agent"), clientIp(c)), {
    httpOnly: true, secure: env().APP_URL.startsWith("https:"), sameSite: "Lax", path: "/", maxAge: SESSION_DAYS * 86_400,
  });

async function sendVerification(u: User) {
  const url = `${env().APP_URL}/verify?token=${await issueToken(u.id, "verify_email")}`;
  await sendEmail(u.email, accountEmail({
    subject: `Confirm your email for ${BRAND}`, heading: "Confirm your email", button: ["Confirm email", url],
    lead: "Confirm this address so we can send you downtime alerts. The link works for 48 hours.",
  }));
}

export const profile = (u: User) => ({
  id: u.id, email: u.email, name: u.name, timezone: u.timezone, emailVerified: !!u.emailVerifiedAt, createdAt: u.createdAt,
  server: { email: emailConfigured(), sms: smsConfigured(), push: pushConfigured(), vapidPublicKey: env().VAPID_PUBLIC_KEY ?? null },
});

export const authRoutes = new Hono<AppEnv>()
  .post("/register", async (c) => {
    if (!env().REGISTRATION_OPEN) throw fail(403, "Registration is closed on this server");
    await limit(c, `register:${clientIp(c)}`, 10, 3600);
    const b = await body(c, z.object({ name: z.string().trim().min(1, "Enter your name").max(80), email, password, timezone: timezone.optional() }));
    const user = await transaction(async (tx) => {
      const [u] = await tx.insert(users).values({ name: b.name, email: b.email, passwordHash: await hashPassword(b.password), timezone: b.timezone }).onConflictDoNothing().returning();
      if (!u) throw fail(409, "An account with that email already exists");
      // The account address becomes an alert channel as soon as it's confirmed.
      await tx.insert(channels).values({ userId: u.id, type: "email", name: "Account email", label: u.email, configEnc: encryptJson({ email: u.email }) });
      return u;
    });
    let emailSent = false;
    try { await sendVerification(user); emailSent = true; } catch (e) { log.warn({ err: (e as Error).message }, "verification email not sent"); }
    await startSession(c, user.id);
    return c.json({ user: profile(user), emailSent }, 201);
  })
  .post("/login", async (c) => {
    const b = await body(c, z.object({ email, password: z.string().min(1, "Enter your password").max(200) }));
    await limit(c, `login-ip:${clientIp(c)}`, 30, 900);
    await limit(c, `login:${sha256(b.email)}:${clientIp(c)}`, 8, 900);
    const [u] = await db().select().from(users).where(eq(users.email, b.email));
    if (!(await checkPassword(u, b.password))) throw fail(401, "Email or password is incorrect");
    await startSession(c, u.id);
    return c.json({ user: profile(u) });
  })
  .post("/logout", async (c) => {
    const t = getCookie(c, cookieName());
    if (t) await db().delete(sessions).where(eq(sessions.tokenHash, sha256(t)));
    deleteCookie(c, cookieName(), { path: "/", secure: env().APP_URL.startsWith("https:") });
    return c.json({ ok: true });
  })
  .post("/forgot", async (c) => {
    await limit(c, `forgot:${clientIp(c)}`, 5, 3600);
    const b = await body(c, z.object({ email }));
    if (!emailConfigured()) throw fail(502, "Email isn't set up on this server, so a reset link can't be sent");
    const [u] = await db().select().from(users).where(eq(users.email, b.email));
    if (u) void issueToken(u.id, "reset_password").then((t) => sendEmail(u.email, accountEmail({
      subject: `Reset your ${BRAND} password`, heading: "Reset your password", button: ["Choose a new password", `${env().APP_URL}/reset?token=${t}`], lead: "The link works once, for the next hour.",
    }))).catch((e) => log.error({ err: (e as Error).message }, "reset email not sent"));
    return c.json({ ok: true }); // identical whether or not the account exists
  })
  .post("/reset", async (c) => {
    await limit(c, `reset:${clientIp(c)}`, 10, 3600);
    const b = await body(c, z.object({ token: z.string().min(20), password }));
    const userId = await consumeToken(b.token, "reset_password");
    if (!userId) throw fail(400, "This reset link has expired or was already used. Ask for a new one.");
    await db().update(users).set({ passwordHash: await hashPassword(b.password) }).where(eq(users.id, userId));
    await db().delete(sessions).where(eq(sessions.userId, userId));
    await db().delete(apiKeys).where(eq(apiKeys.userId, userId)); // whoever knew the old password may have made one
    return c.json({ ok: true });
  })
  .post("/verify", async (c) => {
    await limit(c, `verify:${clientIp(c)}`, 20, 3600);
    const b = await body(c, z.object({ token: z.string().min(20) }));
    const userId = await consumeToken(b.token, "verify_email");
    if (!userId) throw fail(400, "This link has expired or was already used");
    const [u] = await db().update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, userId)).returning();
    await db().update(channels).set({ verifiedAt: new Date() }).where(and(eq(channels.userId, userId), eq(channels.type, "email"), eq(channels.label, u.email)));
    return c.json({ ok: true });
  })
  .post("/resend-verification", requireUser, sessionOnly, async (c) => {
    const u = c.get("user");
    if (u.emailVerifiedAt) return c.json({ ok: true });
    await limit(c, `resend:${u.id}`, 3, 900);
    try { await sendVerification(u); } catch (e) { throw fail(502, (e as Error).message); }
    return c.json({ ok: true });
  });

export const accountRoutes = new Hono<AppEnv>()
  .use(requireUser, sessionOnly)
  .get("/", (c) => c.json(profile(c.get("user"))))
  .patch("/", async (c) => {
    const b = await body(c, z.object({ name: z.string().trim().min(1, "Enter your name").max(80), timezone }).partial());
    if (!Object.keys(b).length) throw fail(422, "Nothing to change");
    const [u] = await db().update(users).set(b).where(eq(users.id, c.get("user").id)).returning();
    return c.json(profile(u));
  })
  .get("/sessions", async (c) => {
    const here = sha256(getCookie(c, cookieName())!);
    const list = await db().select().from(sessions).where(and(eq(sessions.userId, c.get("user").id), gt(sessions.expiresAt, sql`now()`))).orderBy(desc(sessions.lastSeenAt)).limit(50);
    return c.json(list.map((s) => ({ current: s.tokenHash === here, userAgent: s.userAgent, ip: s.ip, createdAt: s.createdAt, lastSeenAt: s.lastSeenAt })));
  })
  .delete("/sessions", async (c) => {
    const r = await db().delete(sessions).where(and(eq(sessions.userId, c.get("user").id), ne(sessions.tokenHash, sha256(getCookie(c, cookieName())!)))).returning({ id: sessions.userId });
    return c.json({ ok: true, count: r.length });
  })
  .get("/system", async (c) => {
    const e = env(), h = await workerHealth();
    return c.json({
      ...h, version: version(), yourAddress: clientIp(c), forwardedFor: c.req.header("x-forwarded-for") ?? null, workerInWeb: e.RUN_WORKER_IN_WEB, externalHeartbeat: !!e.HEARTBEAT_URL, registrationOpen: e.REGISTRATION_OPEN, gaps: await recentGaps(7),
      email: emailConfigured() ? (e.RESEND_API_KEY ? "Resend" : "SMTP") : null, sms: smsConfigured(), push: pushConfigured(), retentionDays: e.RAW_RETENTION_DAYS,
    });
  })
  .post("/password", async (c) => {
    const u = c.get("user");
    await limit(c, `password:${u.id}`, 8, 900);
    const b = await body(c, z.object({ current: z.string(), password }));
    if (!(await checkPassword(u, b.current))) throw fail(400, "Your current password is incorrect");
    await db().update(users).set({ passwordHash: await hashPassword(b.password) }).where(eq(users.id, u.id));
    await db().delete(sessions).where(and(eq(sessions.userId, u.id), ne(sessions.tokenHash, sha256(getCookie(c, cookieName())!))));
    await db().delete(apiKeys).where(eq(apiKeys.userId, u.id));
    return c.json({ ok: true });
  })
  .delete("/", async (c) => {
    const u = c.get("user");
    await limit(c, `delete:${u.id}`, 8, 900);
    const b = await body(c, z.object({ password: z.string() }));
    if (!(await checkPassword(u, b.password))) throw fail(400, "Your password is incorrect");
    await db().delete(users).where(eq(users.id, u.id)); // cascades to everything they own
    deleteCookie(c, cookieName(), { path: "/", secure: env().APP_URL.startsWith("https:") });
    return c.json({ ok: true });
  });

export const keyRoutes = new Hono<AppEnv>()
  .use(requireUser, sessionOnly)
  .get("/", async (c) => c.json(await db().select({ id: apiKeys.id, name: apiKeys.name, prefix: apiKeys.prefix, scope: apiKeys.scope, lastUsedAt: apiKeys.lastUsedAt, createdAt: apiKeys.createdAt })
    .from(apiKeys).where(eq(apiKeys.userId, c.get("user").id)).orderBy(desc(apiKeys.createdAt))))
  .post("/", async (c) => {
    const b = await body(c, z.object({ name: z.string().trim().min(1, "Name this key").max(60), scope: z.enum(["read", "write"]).default("read") }));
    const mine = await db().$count(apiKeys, eq(apiKeys.userId, c.get("user").id));
    if (mine >= 20) throw fail(422, "You can have up to 20 API keys. Revoke one you no longer use.");
    const key = `upk_${randomToken()}`;
    const [k] = await db().insert(apiKeys).values({ userId: c.get("user").id, name: b.name, scope: b.scope, prefix: key.slice(0, 10), keyHash: sha256(key) }).returning();
    return c.json({ id: k.id, name: k.name, scope: k.scope, prefix: k.prefix, key }, 201); // the only time the full key is shown
  })
  .delete("/:id", async (c) => {
    const r = await db().delete(apiKeys).where(and(eq(apiKeys.id, uuid(c)), eq(apiKeys.userId, c.get("user").id))).returning({ id: apiKeys.id });
    if (!r.length) throw notFound("API key");
    return c.json({ ok: true });
  });
