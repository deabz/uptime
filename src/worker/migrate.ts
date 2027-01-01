import { migrate } from "drizzle-orm/node-postgres/migrator";
import { closeDb, db, pool } from "../server/db";
import { dbErrorHint, dbErrorReason } from "../server/db/explain";
import { log } from "../server/log";

async function main() {
  // Two copies can start at once during a deploy. The lock makes the second wait, then find nothing to do.
  const lock = await pool().connect();
  try {
    await lock.query("select pg_advisory_lock(314159265)");
    await migrate(db(), { migrationsFolder: process.env.MIGRATIONS_DIR || "./drizzle" });
  } finally {
    lock.release(true); // closing the connection releases the lock
  }
  log.info("database is up to date");
  await closeDb();
}

main().catch((err) => { log.error({ reason: dbErrorReason(err), fix: dbErrorHint(err) }, "could not set up the database"); process.exit(1); });
