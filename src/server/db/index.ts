import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import { env } from "../env";
import { log } from "../log";
import * as schema from "./schema";

export type Db = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

// Kept on globalThis so Next's dev reloads don't leak pools.
const g = globalThis as unknown as { __pool?: pg.Pool; __db?: Db };

export function pool(): pg.Pool {
  if (!g.__pool) {
    g.__pool = new pg.Pool({
      connectionString: env().DATABASE_URL,
      ssl: env().DATABASE_CA ? { ca: env().DATABASE_CA } : env().DATABASE_SSL ? { rejectUnauthorized: false } : undefined,
      max: env().DATABASE_POOL_MAX, // small on purpose: hosted poolers often allow 15 in total, shared with the old copy during a deploy
      connectionTimeoutMillis: 10_000,
      idleTimeoutMillis: 30_000,
      keepAlive: true,
    });
    // Without this handler, a dropped idle connection would crash the process.
    // The pool replaces broken connections on the next query.
    g.__pool.on("error", (err) => log.warn({ err: err.message }, "idle database connection lost"));
    // The pool only listens while a client is idle. One that drops between two
    // queries of a transaction needs its own listener; the query still rejects.
    g.__pool.on("connect", (client) => client.on("error", (err) => log.warn({ err: err.message }, "database connection lost")));
  }
  return g.__pool;
}

export function db(): Db {
  return (g.__db ??= drizzle(pool(), { schema }));
}

export async function closeDb() {
  await g.__pool?.end();
  g.__pool = g.__db = undefined;
}

/**
 * Runs a transaction on its own connection and always returns that connection.
 * Drizzle's pool-level `transaction()` leaks it when BEGIN itself fails, which
 * would eventually wedge a long-running worker after a few database outages.
 */
export async function transaction<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  const client = await pool().connect();
  try {
    return await drizzle(client, { schema }).transaction(fn);
  } finally {
    client.release();
  }
}
