import { hash, verify } from "@node-rs/argon2";
import { and, eq, gt, sql } from "drizzle-orm";
import { randomToken, sha256 } from "./crypto";
import { db } from "./db";
import { authTokens, sessions, users, type User } from "./db/schema";
import { env } from "./env";

export const SESSION_DAYS = 30;
export const cookieName = () => (env().APP_URL.startsWith("https:") ? "__Host-session" : "session");

// Argon2id with OWASP's recommended minimum parameters.
const ARGON = { memoryCost: 19_456, timeCost: 2, parallelism: 1 };
export const hashPassword = (p: string) => hash(p, ARGON);
let dummy: Promise<string> | undefined;
/** Takes the same time whether or not the account exists. */
export async function checkPassword(user: User | undefined, password: string) {
  const ok = await verify(user?.passwordHash ?? (await (dummy ??= hashPassword("not-a-real-password"))), password);
  return Boolean(user && ok);
}

export async function createSession(userId: string, userAgent?: string, ip?: string) {
  const token = randomToken();
  await db().insert(sessions).values({ tokenHash: sha256(token), userId, userAgent: userAgent?.slice(0, 300), ip, expiresAt: new Date(Date.now() + SESSION_DAYS * 86_400_000) });
  return token;
}

export async function userFromSession(token: string | undefined): Promise<User | null> {
  if (!token) return null;
  const tokenHash = sha256(token);
  const [r] = await db().select({ user: users, seen: sessions.lastSeenAt }).from(sessions).innerJoin(users, eq(users.id, sessions.userId))
    .where(and(eq(sessions.tokenHash, tokenHash), gt(sessions.expiresAt, sql`now()`)));
  if (!r) return null;
  if (Date.now() - +r.seen > 3_600_000)
    await db().update(sessions).set({ lastSeenAt: new Date(), expiresAt: new Date(Date.now() + SESSION_DAYS * 86_400_000) }).where(eq(sessions.tokenHash, tokenHash));
  return r.user;
}

export async function issueToken(userId: string, kind: "verify_email" | "reset_password") {
  const token = randomToken();
  await db().delete(authTokens).where(and(eq(authTokens.userId, userId), eq(authTokens.kind, kind)));
  await db().insert(authTokens).values({ tokenHash: sha256(token), userId, kind, expiresAt: new Date(Date.now() + (kind === "verify_email" ? 48 : 1) * 3_600_000) });
  return token;
}

/** Single use: the row is deleted as it's read. */
export async function consumeToken(token: string, kind: "verify_email" | "reset_password") {
  const [r] = await db().delete(authTokens).where(and(eq(authTokens.tokenHash, sha256(token)), eq(authTokens.kind, kind), gt(authTokens.expiresAt, sql`now()`))).returning();
  return r?.userId ?? null;
}
