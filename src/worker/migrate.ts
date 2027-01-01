import { migrate } from "drizzle-orm/node-postgres/migrator";
import { closeDb, db } from "../server/db";
import { dbErrorHint, dbErrorReason } from "../server/db/explain";
import { log } from "../server/log";

async function main() {
  await migrate(db(), { migrationsFolder: process.env.MIGRATIONS_DIR || "./drizzle" });
  log.info("database is up to date");
  await closeDb();
}

main().catch((err) => { log.error({ reason: dbErrorReason(err), fix: dbErrorHint(err) }, "could not set up the database"); process.exit(1); });
