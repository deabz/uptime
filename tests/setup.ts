import { execSync } from "node:child_process";
import pg from "pg";

const admin = process.env.TEST_DATABASE_ADMIN_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/postgres";
export const testDbUrl = (() => { const u = new URL(admin); u.pathname = "/uptime_test"; return u.href; })();

/** A fresh database per run, built from the real migrations. */
export default async function setup() {
  const c = new pg.Client(admin);
  await c.connect();
  await c.query("drop database if exists uptime_test with (force)");
  await c.query("create database uptime_test");
  await c.end();
  execSync("npx tsx src/worker/migrate.ts", { stdio: "inherit", env: { ...process.env, DATABASE_URL: testDbUrl, APP_URL: "http://localhost:3000", APP_SECRET: "x".repeat(40), LOG_LEVEL: "silent" } });
}
