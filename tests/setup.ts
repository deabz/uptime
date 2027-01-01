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
  // Copies how Supabase sets up a project: "anon" is its public web role, and new tables are open to it by default.
  await c.query("do $$ begin if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if; end $$");
  await c.end();
  const t = new pg.Client(testDbUrl);
  await t.connect();
  await t.query("grant usage on schema public to anon; alter default privileges in schema public grant all on tables to anon");
  await t.end();
  execSync("npx tsx src/worker/migrate.ts", { stdio: "inherit", env: { ...process.env, DATABASE_URL: testDbUrl, APP_URL: "http://localhost:3000", APP_SECRET: "x".repeat(40), LOG_LEVEL: "silent" } });
}
