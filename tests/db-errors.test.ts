import { expect, it } from "vitest";
import { dbErrorHint, dbErrorReason } from "../src/server/db/explain";

const wrap = (code: string, message: string) => new Error("Failed query: select 1", { cause: Object.assign(new Error(message), { code }) });
const pooler = "postgres://postgres.ref:secretpw@aws-0-eu-west-2.pooler.supabase.com:5432/postgres";

it("shows the cause behind a failed query, never the connection string", () => {
  expect(dbErrorReason(wrap("28P01", "password authentication failed"))).toBe("28P01: password authentication failed");
  expect(dbErrorHint(wrap("28P01", "password authentication failed"), pooler)).not.toContain("secretpw");
});
it.each([
  ["placeholder left in", wrap("28P01", "x"), pooler.replace("secretpw", "[secretpw]"), "brackets"],
  ["Supabase direct link", wrap("ENETUNREACH", "connect ENETUNREACH 2a05::1"), "postgres://postgres:pw@db.ref.supabase.co:5432/postgres", "Session pooler"],
  ["wrong password", wrap("28P01", "password authentication failed"), pooler, "password in DATABASE_URL is wrong"],
  ["wrong pooler user", wrap("XX000", "Tenant or user not found"), pooler, "postgres.<project-ref>"],
  ["unknown host", wrap("ENOTFOUND", "getaddrinfo ENOTFOUND x"), "postgres://a:b@x.example/db", "doesn't exist"],
])("explains: %s", (_n, err, url, expected) => expect(dbErrorHint(err, url)).toContain(expected));
