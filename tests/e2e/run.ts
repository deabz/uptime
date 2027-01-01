/**
 * The whole product, end to end: production web server and worker as separate
 * processes, a real Postgres database and a real browser. Only the outside world is
 * replaced: the monitored site is the simulator, and Resend/Twilio are a local
 * HTTP server that records exactly what would have been sent.
 *
 *   npm run build && npm run test:e2e
 */
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import pg from "pg";
import { chromium } from "playwright-core";
import { startProviderStub, startSimulator } from "../simulator";

const PORT = 3100, APP = `http://localhost:${PORT}`, OUT = "test-artifacts";
const admin = process.env.TEST_DATABASE_ADMIN_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/postgres";
const url = new URL(admin); url.pathname = "/uptime_e2e";
mkdirSync(OUT, { recursive: true });

const sim = await startSimulator(), stub = await startProviderStub();
const env = {
  ...process.env, NODE_ENV: "production" as const, PORT: String(PORT), DATABASE_URL: url.href, APP_URL: APP, APP_SECRET: "e2e-secret-".repeat(4), LOG_LEVEL: "warn", TRUSTED_PROXY_HOPS: "0",
  EMAIL_FROM: "alerts@example.com", RESEND_API_KEY: "re_e2e", RESEND_API_BASE: stub.url, TWILIO_ACCOUNT_SID: "AC1", TWILIO_AUTH_TOKEN: "t", TWILIO_FROM: "+15005550006", TWILIO_API_BASE: stub.url,
  UNSAFE_TEST_ALLOW_HOSTS: `127.0.0.1:${sim.port}`, CONNECTIVITY_CHECK_URLS: "",
};
const procs: ChildProcess[] = [];
const start = (args: string[]) => { const p = spawn("node", args, { env, stdio: "inherit" }); procs.push(p); return p; };
const until = async (what: string, fn: () => boolean | Promise<boolean>, ms = 60_000) => {
  for (const t = Date.now(); Date.now() - t < ms; await new Promise((r) => setTimeout(r, 300))) if (await fn()) return console.log(`  ok  ${what}`);
  throw new Error(`Timed out waiting for: ${what}`);
};
let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined, failed = false;
try {
  const c = new pg.Client(admin); await c.connect();
  await c.query("drop database if exists uptime_e2e with (force)"); await c.query("create database uptime_e2e"); await c.end();
  await new Promise<void>((res, rej) => start(["dist/migrate.cjs"]).on("exit", (code) => (code ? rej(new Error("migration failed")) : res())));
  start([".next/standalone/server.js"]);
  const worker = start(["dist/index.cjs"]);
  await until("web server and worker are healthy", async () => (await fetch(`${APP}/api/health`).catch(() => null))?.status === 200);

  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: ["--no-proxy-server"] });
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  const page = await ctx.newPage(), problems: string[] = [];
  page.on("pageerror", (e) => problems.push(e.message));
  page.on("console", (m) => m.type() === "error" && !m.text().includes("422") && problems.push(m.text())); // one 422 is provoked on purpose
  const shot = (n: string) => page.screenshot({ path: `${OUT}/${n}.png`, fullPage: true });

  await page.goto(`${APP}/register`);
  await page.getByLabel("Name").fill("Arian"); await page.getByLabel("Email").fill("owner@example.com"); await page.getByLabel("Password").fill("correct horse battery");
  await page.getByRole("button", { name: "Create account" }).click();
  await page.waitForURL("**/dashboard"); await page.getByText("Add the first site to watch").waitFor(); await page.waitForTimeout(900); await shot("onboarding");
  await page.goto(stub.emails()[0].text.match(/http\S+\/verify\S+/)![0]); await page.getByText("Email confirmed").waitFor();
  console.log("  ok  registered and confirmed email through the emailed link");

  await page.goto(`${APP}/notifications`);
  await page.getByRole("button", { name: /^SMS/ }).click(); await page.getByLabel("Mobile number").fill("+44 7700 900123"); await page.getByRole("button", { name: "Send code" }).click();
  await page.getByLabel("6-digit code").fill(await (async () => { await page.getByLabel("6-digit code").waitFor(); return stub.sms().at(-1)!.Body.match(/\d{6}/)![0]; })());
  await page.getByRole("button", { name: "Confirm", exact: true }).click();
  await page.getByRole("button", { name: "Send test" }).nth(1).click(); await page.getByText("Test accepted").waitFor(); await shot("notifications");
  console.log("  ok  added, verified and tested an SMS channel");

  await page.goto(`${APP}/monitors/new`);
  await page.getByLabel("Address").fill("http://169.254.169.254/latest/meta-data"); await page.getByLabel("Name", { exact: true }).fill("Nope"); await page.getByRole("button", { name: "Add monitor" }).click();
  await page.getByText("Private, local and reserved").first().waitFor(); console.log("  ok  refused an internal address");
  await page.getByLabel("Address").fill(`${sim.url}/site`); await page.getByLabel("Name", { exact: true }).fill("Shop"); await page.getByLabel("Check every").selectOption("60");
  await page.getByRole("button", { name: "Request, rules and alert settings" }).click(); await page.waitForTimeout(400);
  await page.getByLabel("Failed checks in a row").fill("2"); await page.getByLabel("Seconds between retries").fill("10");
  await page.getByRole("button", { name: "Try it now" }).click(); await page.getByText("That works.").waitFor(); await shot("monitor-form");
  await page.getByRole("button", { name: "Add monitor" }).click(); await page.getByText("Responding normally").waitFor({ timeout: 20_000 });
  console.log("  ok  added a monitor and saw it go UP");

  const state = await ctx.storageState(); await ctx.close(); stub.reset();
  console.log("  --  browser closed: the next part runs without it");
  sim.setMode("503"); const broke = Date.now();
  await until("down email and SMS sent with no browser open", () => stub.emails().length === 1 && stub.sms().length === 1, 120_000);
  console.log(`      ${Math.round((Date.now() - broke) / 1000)}s after the site broke: "${stub.sms()[0].Body}"`);
  await new Promise((r) => setTimeout(r, 65_000)); // long enough for another full check
  if (stub.calls.length !== 2) throw new Error("repeat alerts were sent");
  console.log("  ok  no repeat alerts while it stayed down");
  sim.setMode("ok");
  await until("recovery email and SMS sent", () => stub.emails().length === 2 && stub.sms().length === 2, 120_000);
  console.log(`      "${stub.sms()[1].Body}"`);

  const again = await browser.newContext({ viewport: { width: 1360, height: 900 }, storageState: state }), p2 = await again.newPage();
  p2.on("pageerror", (e) => problems.push(e.message));
  await p2.goto(`${APP}/incidents`); await p2.getByText("HTTP 503 received").first().click(); await p2.getByText("Back online after").waitFor(); await p2.waitForTimeout(600);
  await p2.screenshot({ path: `${OUT}/incident.png`, fullPage: true });
  console.log("  ok  the incident's timeline is on record");
  await p2.goto(`${APP}/status-pages`); await p2.getByRole("button", { name: "Create status page" }).click(); await p2.getByLabel("Title").fill("Shop status"); await p2.getByLabel("Shop", { exact: true }).check();
  await p2.getByRole("dialog").getByRole("button", { name: "Create status page" }).click(); await p2.getByText("/s/shop-status").first().waitFor();
  const visitor = await (await browser.newContext({ viewport: { width: 390, height: 844 } })).newPage(); // signed out, on a phone
  await visitor.goto(`${APP}/s/shop-status`); await visitor.getByText("Everything is working").waitFor();
  if ((await visitor.content()).includes("127.0.0.1")) throw new Error("the status page leaked a private address");
  if (await visitor.evaluate(() => document.documentElement.scrollWidth > innerWidth)) throw new Error("the status page overflows on a phone");
  console.log("  ok  published a status page that a signed-out visitor can read");
  const gone = new Promise((r) => worker.on("exit", r)); worker.kill("SIGTERM"); await gone;
  await until("health turns 503 when the worker stops", async () => (await fetch(`${APP}/api/health`)).status === 503);
  if (problems.length) throw new Error(`Browser errors:\n${problems.join("\n")}`);
  console.log("  ok  no browser errors\n\nEnd-to-end run passed");
} catch (e) { failed = true; console.error("\nEnd-to-end run FAILED:", e); }
finally { await browser?.close(); procs.forEach((p) => p.kill()); await sim.close(); await stub.close(); }
process.exit(failed ? 1 : 0);
