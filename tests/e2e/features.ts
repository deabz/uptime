/**
 * Every feature, used the way a person would use it: clicks and typing in a real
 * browser against the production build, with the worker as its own process. The
 * database is read only to prove what the page claims (and to reset rate limits,
 * which are real and would otherwise make this run take an hour).
 *
 *   npm run build && CHROMIUM_PATH=/path/to/chrome npx tsx tests/e2e/features.ts
 *
 * A failed step is recorded, screenshotted to test-artifacts/, and the run goes on.
 * The exit code is 1 if any step failed.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createHmac } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import net, { type AddressInfo } from "node:net";
import pg from "pg";
import { chromium, type Browser, type BrowserContext, type Locator, type Page } from "playwright-core";
import { startProviderStub, startSimulator, startTlsSite } from "../simulator";

const PORT = 3400, APP = `http://localhost:${PORT}`, DB = "uptime_features", OUT = "test-artifacts";
const admin = process.env.TEST_DATABASE_ADMIN_URL ?? "postgres://postgres:postgres@127.0.0.1:5432/postgres";
const dbUrl = new URL(admin); dbUrl.pathname = `/${DB}`;
mkdirSync(OUT, { recursive: true });

/* ------------------------------------------------------------ the outside world */

const shop = await startSimulator(), planned = await startSimulator(), misc = await startSimulator(); // each has its own mode
const stub = await startProviderStub(), tls = await startTlsSite(5);
/** A port nothing listens on: taken, noted and given back. */
const closedPort = await new Promise<number>((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = (s.address() as AddressInfo).port; s.close(() => r(p)); }); });
const env = {
  ...process.env, NODE_ENV: "production" as const, PORT: String(PORT), DATABASE_URL: dbUrl.href, APP_URL: APP, APP_SECRET: "features-secret-".repeat(3), LOG_LEVEL: "warn", TRUSTED_PROXY_HOPS: "0",
  EMAIL_FROM: "alerts@example.com", RESEND_API_KEY: "re_features", RESEND_API_BASE: stub.url, TWILIO_ACCOUNT_SID: "AC1", TWILIO_AUTH_TOKEN: "t", TWILIO_FROM: "+15005550006", TWILIO_API_BASE: stub.url,
  CONNECTIVITY_CHECK_URLS: "", GIT_COMMIT: "abc1234def", UNSAFE_TEST_ALLOW_HOSTS: [shop, planned, misc, stub, tls].map((s) => s.port).concat(closedPort).map((p) => `127.0.0.1:${p}`).join(","),
};
const procs = new Set<ChildProcess>();
const start = (args: string[], extra: Record<string, string> = {}) => { const p = spawn("node", args, { env: { ...env, ...extra }, stdio: "inherit" }); procs.add(p); p.on("exit", () => procs.delete(p)); return p; };
const stop = (p: ChildProcess, signal: NodeJS.Signals = "SIGTERM") => new Promise<void>((r) => { if (p.exitCode !== null || p.signalCode) return r(); p.once("exit", () => r()); p.kill(signal); });

/* --------------------------------------------------------------------- helpers */

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
function ok(cond: unknown, what: string): asserts cond { if (!cond) throw new Error(what); }
const same = (got: unknown, want: unknown, what: string) => ok(JSON.stringify(got) === JSON.stringify(want), `${what}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
async function until(what: string, fn: () => unknown, ms = 30_000) {
  for (const t = Date.now(); Date.now() - t < ms; await sleep(250)) if (await fn()) return;
  throw new Error(`Timed out after ${ms / 1000}s waiting for: ${what}`);
}
let pool: pg.Pool;
const q = async <T = Record<string, unknown>>(text: string, args: unknown[] = []) => (await pool.query(text, args)).rows as T[];
const count = async (text: string, args: unknown[] = []) => Number((await q<{ n: string }>(`select count(*) n from ${text}`, args))[0].n);
/** The limits themselves have their own tests. Here they would only slow things down. */
const clearLimits = () => pool.query("delete from rate_limits");

let browser: Browser, passed = 0, current = "";
const failures: string[] = [], unexpected: string[] = [];
type Expected = { status: number; path: RegExp };
/** HTTP errors a step provokes on purpose. Each entry excuses one message, so a surprise second one still counts. */
let expected: Expected[] = [];
const expectHttp = (status: number, path: RegExp, times = 1) => { for (let i = 0; i < times; i++) expected.push({ status, path }); };
function watch(ctx: BrowserContext) {
  ctx.on("page", (p) => {
    const note = (kind: string, text: string) => unexpected.push(`[${current}] ${new URL(p.url(), APP).pathname} ${kind}: ${text}`);
    p.on("pageerror", (e) => note("page error", e.message));
    p.on("console", (m) => {
      if (m.type() !== "error" && !/Content.Security.Policy/i.test(m.text())) return;
      const status = Number(m.text().match(/status of (\d+)/)?.[1]), i = expected.findIndex((x) => x.status === status && x.path.test(m.location().url));
      if (i >= 0) expected.splice(i, 1); else note("console", `${m.text()} (${m.location().url})`);
    });
    p.on("response", (r) => { if (r.status() >= 500 && !expected.some((x) => x.status === r.status() && x.path.test(r.url()))) note("server error", `${r.status()} ${r.url()}`); });
  });
  return ctx;
}
// A browser in another time zone than the server, so any mix-up between the two shows.
const TZ = "America/New_York";
const newContext = async (o: Parameters<Browser["newContext"]>[0] = {}) => watch(await browser.newContext({ viewport: { width: 1360, height: 900 }, timezoneId: TZ, ...o }));
let page: Page; // the owner's own tab

async function step(name: string, fn: () => Promise<void>) {
  current = name; const t = Date.now();
  try { await fn(); passed++; console.log(`  ok    ${name} (${((Date.now() - t) / 1000).toFixed(1)}s)`); }
  catch (e) {
    failures.push(name); console.log(`  FAIL  ${name}\n        ${String((e as Error).message).split("\n").slice(0, 12).join("\n        ")}`);
    await page?.screenshot({ path: `${OUT}/features-fail-${failures.length}.png`, fullPage: true }).catch(() => {});
    console.log(`        at ${page?.url()}, screenshot features-fail-${failures.length}.png`);
  }
}
const section = (t: string) => console.log(`\n${t}`);
const go = (path: string, p = page) => p.goto(`${APP}${path}`);
const button = (name: string | RegExp, within: Page | Locator = page) => within.getByRole("button", { name, exact: typeof name === "string" });
const toast = (text: string | RegExp, p = page) => p.locator("[data-sonner-toast]").filter({ hasText: text }).first().waitFor();
const dialog = (name: string | RegExp, p = page) => p.getByRole("dialog", { name });
const card = (name: string) => page.getByRole("article").filter({ has: page.getByRole("link", { name, exact: true }) });
const names = async () => (await page.getByRole("article").locator("a.title").allTextContents()).sort();

async function logIn(email: string, password: string, p = page) {
  await go("/login", p); await p.getByLabel("Email").fill(email); await p.getByLabel("Password").fill(password); await button("Log in", p).click();
}
const signedOut = async (p: Page) => { await go("/dashboard", p); await p.waitForURL("**/login**"); };

type New = {
  type?: "Port" | "DNS record"; target: string; name: string; every?: string; header?: [string, string]; keyword?: string; absent?: boolean; json?: [string, string, string]; threshold?: number; timeout?: number;
  slowAbove?: number; quiet?: boolean; anyCert?: boolean; group?: string; tags?: string; method?: string; body?: string;
};
const ids: Record<string, string> = {};
const openMore = async () => { const b = button("Request, rules and alert settings"); if ((await b.getAttribute("aria-expanded")) !== "true") await b.click(); await page.getByLabel("Failed checks in a row").waitFor(); };
/** Fills in the real form. Alerts after one failure, so a run doesn't spend minutes on retries. */
async function fillMonitor(o: New) {
  await go("/monitors/new");
  if (o.type) await page.getByRole("radio", { name: o.type }).click();
  await page.getByLabel(o.type === "Port" ? "Host and port" : o.type === "DNS record" ? "Domain" : "Address", { exact: true }).fill(o.target);
  await page.getByLabel("Name", { exact: true }).fill(o.name); await page.getByLabel("Check every").selectOption({ label: o.every ?? "1 minute" });
  await openMore();
  await page.getByLabel("Failed checks in a row").fill(String(o.threshold ?? 1)); await page.getByLabel("Seconds between retries").fill("10");
  if (o.timeout) await page.getByLabel("Time limit, in seconds").fill(String(o.timeout));
  if (o.slowAbove) await page.getByLabel("Mark as slow above").fill(String(o.slowAbove));
  if (o.method) await page.getByLabel("Method").selectOption(o.method);
  if (o.body) await page.getByLabel("Body").fill(o.body);
  if (o.header) { await button("Add header").click(); await page.getByLabel("Header name").fill(o.header[0]); await page.getByLabel("Header value").fill(o.header[1]); }
  if (o.keyword) { await page.getByLabel("Text", { exact: true }).fill(o.keyword); if (o.absent) await page.getByLabel("Text rule").selectOption({ label: "Must not contain" }); }
  if (o.json) { await button("Add JSON rule").click(); await page.getByLabel("JSON path").fill(o.json[0]); await page.getByLabel("Condition").selectOption({ label: o.json[1] }); await page.getByLabel("Expected value").last().fill(o.json[2]); }
  if (o.anyCert) await page.getByRole("switch", { name: "Require a valid certificate" }).click();
  if (o.group) await page.getByLabel("Group", { exact: true }).fill(o.group);
  if (o.tags) await page.getByLabel("Tags").fill(o.tags);
  if (o.quiet) await page.getByRole("switch", { name: "Alert through every channel" }).click();
}
async function addMonitor(o: New) {
  await fillMonitor(o); await button("Add monitor").click();
  await page.waitForURL(/\/monitors\/[0-9a-f-]{36}$/); ids[o.name] = page.url().split("/").pop()!;
  await page.getByRole("heading", { level: 1, name: o.name }).waitFor();
}
/** The coloured line at the top of a monitor's page: its status, and why. */
const banner = () => page.locator("main div.rounded-2xl.border.px-5.py-4").first();
async function shows(status: string, why: string | RegExp, ms = 30_000) {
  try { await banner().getByText(status, { exact: true }).waitFor({ timeout: ms }); await banner().getByText(why).waitFor({ timeout: 12_000 }); }
  catch { throw new Error(`expected ${status} / ${why}, the page says: ${(await banner().innerText().catch(() => "nothing")).replace(/\n+/g, " | ")}`); }
}
const checksOf = (name: string) => count("checks where monitor_id = $1", [ids[name]]);
/** Presses Check now and waits for that check to be recorded. */
async function checkNow(name: string) {
  if (!page.url().endsWith(ids[name])) await go(`/monitors/${ids[name]}`);
  const before = await checksOf(name);
  await button("Check now").click();
  await until(`a new check of ${name}`, async () => (await checksOf(name)) > before, 20_000);
}
const SITE: Record<string, number> = { "Shop front": shop.port, "Database host": planned.port, "Lenient TLS": tls.port }; // texts name the address, not the monitor
const about = (name: string) => ({
  emails: stub.emails().filter((e) => e.subject.includes(name)), sms: stub.sms().filter((s) => s.Body.includes(`127.0.0.1:${SITE[name]}`)), hooks: stub.hooks().map((h) => JSON.parse(h.body)).filter((h) => h.data.monitorName === name),
});
const channel = (name: string) => page.locator("main section").filter({ has: page.getByRole("heading", { name, exact: true }) }).filter({ has: page.getByRole("button", { name: "Remove" }) });
const flip = async (sw: Locator, to: boolean) => { await sw.click(); await until("the switch to change", async () => (await sw.getAttribute("aria-checked")) === String(to), 8000); };
const localTime = (minutes: number) => page.evaluate((m) => { const d = new Date(Date.now() + m * 60_000); return new Date(+d - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); }, minutes);

/* ------------------------------------------------------------------------- run */

const EMAIL = "owner@example.com";
let password = "correct horse battery", web: ChildProcess, worker: ChildProcess;
const WEB = [".next/standalone/server.js"], WORKER = ["dist/index.cjs"];
const healthy = async () => (await fetch(`${APP}/api/health`).catch(() => null))?.status === 200;

try {
  const c = new pg.Client(admin); await c.connect();
  await c.query(`drop database if exists ${DB} with (force)`); await c.query(`create database ${DB}`); await c.end();
  await new Promise<void>((res, rej) => start(["dist/migrate.cjs"]).on("exit", (code) => (code ? rej(new Error("migration failed")) : res())));
  pool = new pg.Pool({ connectionString: dbUrl.href, max: 2 });
  web = start(WEB); worker = start(WORKER);
  await until("the web server and worker to be healthy", healthy, 60_000);
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined, args: ["--no-proxy-server"] });
  const owner = await newContext(); page = await owner.newPage(); page.setDefaultTimeout(15_000);

  section("The test itself");
  await step("the error collector sees page errors, console errors and CSP violations", async () => {
    await go("/login");
    await page.evaluate(() => { console.error("probe-console"); setTimeout(() => { throw new Error("probe-throw"); }); const d = document.createElement("div"); d.innerHTML = `<img src="data:," onerror="window.__injected = 1">`; document.body.append(d); });
    await sleep(500);
    const probes = unexpected.splice(0);
    for (const want of ["probe-console", "probe-throw", "Content Security Policy"]) ok(probes.some((p) => p.includes(want)), `the collector missed ${want}: ${probes.join("; ")}`);
    same(probes.length, 3, `only the three probes: ${probes.join("; ")}`);
    ok(!(await page.evaluate(() => "__injected" in window)), "an injected inline handler ran");
  });

  section("Account");
  await step("register, and confirm the address with the emailed link", async () => {
    await go("/register");
    await page.getByLabel("Name").fill("Arian Test"); await page.getByLabel("Email").fill(EMAIL); await page.getByLabel("Password").fill(password); await button("Create account").click();
    await page.waitForURL("**/dashboard"); await page.getByText("Hello, Arian").waitFor(); await page.getByText(`Confirm ${EMAIL} to get alerts`).waitFor();
    same(stub.emails().map((e) => e.to), [[EMAIL]], "one confirmation email");
    await page.goto(stub.emails()[0].text.match(/http\S+\/verify\S+/)![0]); await page.getByText("Email confirmed").waitFor();
    await go("/dashboard"); await page.getByText("Add the first site to watch").waitFor();
    same(await page.getByText(`Confirm ${EMAIL} to get alerts`).count(), 0, "confirm banner after confirming");
    same((await q("select timezone from users"))[0], { timezone: TZ }, "the account takes the browser's time zone");
  });
  await step("log out", async () => {
    await button("Log out").click(); await page.waitForURL(`${APP}/`); await page.getByRole("link", { name: "Sign up" }).waitFor();
    await signedOut(page); same(await count("sessions"), 0, "sessions left");
  });
  await step("a wrong password is refused, the right one works", async () => {
    expectHttp(401, /auth\/login/); await logIn(EMAIL, "not the password"); await page.getByText("Email or password is incorrect").waitFor(); ok(page.url().includes("/login"), "should stay on the login page");
    await page.getByLabel("Password").fill(password); await button("Log in").click(); await page.waitForURL("**/dashboard");
  });
  await step("forgotten password: emailed link, new password, old one stops working", async () => {
    await button("Log out").click(); await page.waitForURL(`${APP}/`); stub.reset();
    await go("/login"); await page.getByRole("link", { name: "Forgot your password?" }).click(); await page.waitForURL("**/forgot"); await page.getByLabel("Email").fill(EMAIL); await button("Send reset link").click();
    await page.getByText("Check your inbox").waitFor(); await until("the reset email", () => stub.emails().length === 1);
    const link = stub.emails()[0].text.match(/http\S+\/reset\S+/)![0], old = password; password = "a brand new passphrase";
    await page.goto(link); await page.getByLabel("New password").fill(password); await button("Change password").click(); await page.getByText("Password changed").waitFor();
    expectHttp(401, /auth\/login/); await logIn(EMAIL, old); await page.getByText("Email or password is incorrect").waitFor();
    await logIn(EMAIL, password); await page.waitForURL("**/dashboard");
    const other = await (await newContext()).newPage(); await other.goto(link); await other.getByLabel("New password").fill("used the link twice"); expectHttp(400, /auth\/reset/); await button("Change password", other).click();
    await other.getByText("expired or was already used").waitFor(); await other.context().close();
  });
  await step("change password in settings, which signs other devices out", async () => {
    const other = await (await newContext()).newPage(); await logIn(EMAIL, password, other); await other.waitForURL("**/dashboard"); await other.goto("about:blank");
    const fill = async (a: string, b: string) => { await page.getByLabel("Current password").fill(a); await page.getByLabel("New password").fill(b); await button("Change password").click(); };
    await go("/settings"); expectHttp(400, /account\/password/); await fill("wrong one entirely", "another passphrase"); await toast("Your current password is incorrect");
    const old = password; password = "the third passphrase"; await fill(old, password); await toast("Password changed"); await until("the form to clear", async () => (await page.getByLabel("Current password").inputValue()) === "", 5000);
    await signedOut(other); expectHttp(401, /auth\/login/); await logIn(EMAIL, old, other); await other.getByText("Email or password is incorrect").waitFor(); await other.context().close();
  });
  await step("session list, and Log out everywhere else", async () => {
    await clearLimits();
    const other = await (await newContext({ userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0" })).newPage();
    await logIn(EMAIL, password, other); await other.waitForURL("**/dashboard"); await other.goto("about:blank");
    await go("/settings"); const panel = page.locator("section").filter({ has: page.getByRole("heading", { name: "Where you're logged in" }) });
    await panel.getByText("Firefox on Windows").waitFor(); await panel.getByText("This device").waitFor(); same(await panel.getByRole("listitem").count(), 2, "sessions listed");
    await button("Log out everywhere else").click(); await toast("Logged out everywhere else"); await panel.getByText("Firefox on Windows").waitFor({ state: "detached" }); same(await panel.getByRole("listitem").count(), 1, "sessions listed after");
    await signedOut(other); await other.context().close(); await go("/dashboard"); await page.getByText("Hello, Arian").waitFor();
  });
  await step("details: a new name and time zone are saved", async () => {
    await go("/settings"); await page.getByLabel("Name", { exact: true }).fill("Arian Renamed"); await page.getByLabel("Time zone").selectOption("Asia/Tokyo"); await button("Save details").click(); await toast("Details saved");
    await page.reload(); await until("the saved values", async () => (await page.getByLabel("Name", { exact: true }).inputValue()) === "Arian Renamed" && (await page.getByLabel("Time zone").inputValue()) === "Asia/Tokyo", 8000);
  });
  await step("the System panel reports the real setup", async () => {
    const panel = page.locator("section").filter({ has: page.getByRole("heading", { name: "System" }) });
    await panel.getByText(/Running, last seen/).waitFor(); const text = await panel.innerText();
    for (const want of ["Through Resend", "Through Twilio", "Open to anyone", "abc1234", "30 days", "Browser notifications"]) ok(text.includes(want), `System panel lacks "${want}": ${text}`);
  });

  section("Channels");
  await step("SMS: wrong code rejected, right code accepted, test arrives", async () => {
    stub.reset(); await clearLimits(); await go("/notifications");
    await button(/^SMS/).click(); await page.getByLabel("Mobile number").fill("07700 900123"); expectHttp(422, /channels$/); await button("Send code").click(); await page.getByText("Use the international format").waitFor();
    await page.getByLabel("Mobile number").fill("+44 7700 900123"); await button("Send code").click();
    await page.getByLabel("6-digit code").waitFor(); const code = stub.sms().at(-1)!.Body.match(/\d{6}/)![0];
    expectHttp(400, /verify$/); await page.getByLabel("6-digit code").fill(code === "111111" ? "222222" : "111111"); await button("Confirm").click(); await page.getByText("That code isn't right").waitFor();
    same(await count("channels where type = 'sms' and verified_at is not null"), 0, "verified after a wrong code");
    await page.getByLabel("6-digit code").fill(code); await button("Confirm").click(); await channel("SMS").getByRole("button", { name: "Send test" }).waitFor();
    stub.reset(); await button("Send test", channel("SMS")).click(); await toast("Test accepted"); await until("the test text", () => stub.sms().length); same(stub.sms().map((s) => s.To), ["+447700900123"], "test texts");
  });
  await step("email: second address, wrong code rejected, right code accepted, test arrives", async () => {
    await button(/^Email/).click(); const d = dialog("Add Email"); await d.getByLabel("Email address").fill("work@example.com"); await d.getByLabel("Name").fill("Work email"); await button("Send code", d).click();
    await page.getByLabel("6-digit code").waitFor(); const mail = stub.emails().at(-1)!; same(mail.to, ["work@example.com"], "code goes to"); const code = mail.subject.match(/\d{6}/)![0];
    expectHttp(400, /verify$/); await page.getByLabel("6-digit code").fill(code === "111111" ? "222222" : "111111"); await button("Confirm").click(); await page.getByText("That code isn't right").waitFor();
    await page.getByLabel("6-digit code").fill(code); await button("Confirm").click(); await channel("Work email").getByRole("button", { name: "Send test" }).waitFor();
    stub.reset(); await button("Send test", channel("Work email")).click(); await until("the test email", () => stub.emails().length); same(stub.emails().map((e) => [e.to[0], e.subject]), [["work@example.com", "Test alert from Stillup"]], "test emails");
  });
  let secret = "";
  await step("webhook: private address refused, test arrives with a valid signature", async () => {
    await button(/^Webhook/).click(); const d = dialog("Add Webhook"); await d.getByLabel("Address").fill("http://10.0.0.1/hook"); expectHttp(422, /channels$/); await button("Add channel", d).click(); await d.getByText("That address can't be used").waitFor();
    await d.getByLabel("Address").fill(`${stub.url}/hook`); await button("Add channel", d).click(); await channel("Webhook").waitFor();
    await button("Show", channel("Webhook")).click(); secret = (await channel("Webhook").locator("code").innerText()).trim(); stub.reset();
    await button("Send test", channel("Webhook")).click(); await until("the test request", () => stub.hooks().length === 1, 10_000);
    const h = stub.hooks()[0], [, t, v1] = String(h.headers["x-uptime-signature"]).match(/^t=(\d+),v1=(\w+)$/)!;
    same(v1, createHmac("sha256", secret).update(`${t}.${h.body}`).digest("hex"), "signature"); same(JSON.parse(h.body).event, "monitor.test", "event");
  });
  await step("a test the provider refuses is reported as refused", async () => {
    stub.failNext({ status: 400, body: JSON.stringify({ message: "number is blocked" }) }); expectHttp(502, /test$/); await button("Send test", channel("SMS")).click(); await toast("number is blocked");
    await page.getByText(/Twilio rejected the message \(HTTP 400\)/).last().waitFor();
  });

  section("An outage from start to finish");
  await step("add a website through the form and see it come up", async () => {
    await clearLimits(); expectHttp(422, /monitors$/);
    await fillMonitor({ target: "http://169.254.169.254/latest", name: "Nope" }); await button("Add monitor").click(); await page.getByText("Private, local and reserved").first().waitFor();
    await addMonitor({ target: `${shop.url}/site`, name: "Shop front", tags: "production, client", group: "Shops" }); await shows("Up", "Responding normally");
  });
  await step("turn off Goes down for SMS, then break the site: email and webhook hear, SMS doesn't", async () => {
    await go("/notifications"); await flip(channel("SMS").getByRole("switch", { name: "Goes down" }), false); stub.reset();
    shop.setMode("500"); await checkNow("Shop front"); await shows("Down", "HTTP 500 received, expected 200-299");
    await until("two emails and a webhook", () => about("Shop front").emails.length === 2 && about("Shop front").hooks.length === 1); await sleep(4000);
    const a = about("Shop front"); same([a.emails.length, a.hooks.length, a.sms.length], [2, 1, 0], "emails, webhooks, texts"); same(a.hooks[0].event, "monitor.down", "event");
    same(a.emails.map((e) => e.to[0]).sort(), [EMAIL, "work@example.com"], "emailed"); ok(a.emails[0].subject === "Down: Shop front (HTTP 500)", a.emails[0].subject);
    ok(/GMT\+9|JST/.test(a.emails[0].text), `times in the alert should be in the account's time zone: ${a.emails[0].text}`);
  });
  await step('the browser tab says "(1 down)" on every page while it lasts', async () => {
    await go("/dashboard"); await until("the tab title", async () => (await page.title()).startsWith("(1 down) "), 20_000); await page.getByRole("heading", { level: 1, name: "1 of 1 site is down" }).waitFor();
    await page.getByRole("link", { name: "Settings" }).first().click(); await page.waitForURL("**/settings"); await sleep(800); ok((await page.title()).startsWith("(1 down) "), `title after moving page: ${await page.title()}`);
  });
  await step("the incident page: timeline, a note, what happened and how it was fixed", async () => {
    await go("/incidents"); await page.getByRole("link", { name: /Shop front/ }).first().click(); await page.getByRole("heading", { level: 1, name: "Shop front is down" }).waitFor();
    for (const t of ["First failed check: HTTP 500 received", "Confirmed down after 1 failed check", "Queued 3 downtime alerts", "and counting"]) await page.getByText(t).first().waitFor();
    await page.getByLabel("Add a note").fill("Restarted the web server"); await button("Add note").click(); await page.getByRole("listitem").filter({ hasText: "Note: Restarted the web server" }).waitFor();
    await page.getByLabel("What happened").fill("Checkout was unavailable."); await page.getByLabel("How it was fixed").fill("We rolled back a bad release."); await button("Save incident").click(); await toast("Incident saved");
    await page.reload(); await page.getByText("Note: ").waitFor(); same([await page.getByLabel("What happened").inputValue(), await page.getByLabel("How it was fixed").inputValue()], ["Checkout was unavailable.", "We rolled back a bad release."], "after a reload");
  });
  await step("recovery resolves the incident with a duration, and SMS hears this time", async () => {
    const incident = page.url(); stub.reset(); shop.setMode("ok"); await checkNow("Shop front"); await shows("Up", "Responding normally");
    await until("recovery on every channel", () => about("Shop front").emails.length === 2 && about("Shop front").hooks.length === 1 && about("Shop front").sms.length === 1);
    same(about("Shop front").hooks[0].event, "monitor.recovery", "event");
    await page.goto(incident); await page.getByRole("heading", { level: 1, name: "Shop front was down" }).waitFor(); await page.getByText("total downtime").waitFor(); await page.getByText("Resolved", { exact: true }).waitFor();
    const [i] = await q<{ s: number }>("select round(extract(epoch from resolved_at - started_at))::int s from incidents"); ok(i.s > 0, "no duration");
    const said = (await page.locator(".display.num").innerText()).trim(); ok(said === (i.s < 60 ? `${i.s} second${i.s === 1 ? "" : "s"}` : `${Math.round(i.s / 60)} minute${Math.round(i.s / 60) === 1 ? "" : "s"}`), `page says ${said}, database says ${i.s}s`);
    await page.getByText(/^Back online after/).waitFor(); await go("/dashboard"); await until("the tab title to clear", async () => !(await page.title()).includes("down)"), 20_000);
  });
  await step("switched-off and removed channels stay silent", async () => {
    await go("/notifications"); await button("Remove", channel("Webhook")).click(); await button("Remove channel", dialog("Remove Webhook?")).click(); await channel("Webhook").waitFor({ state: "detached" });
    await flip(channel("Account email").getByRole("switch", { name: "Account email on" }), false); await flip(channel("SMS").getByRole("switch", { name: "Goes down" }), true); await flip(channel("SMS").getByRole("switch", { name: "Comes back" }), false); stub.reset();
    shop.setMode("404"); await checkNow("Shop front"); await shows("Down", "HTTP 404 received"); await until("email and text", () => about("Shop front").emails.length === 1 && about("Shop front").sms.length === 1); await sleep(3000);
    same([about("Shop front").emails.map((e) => e.to[0]), about("Shop front").sms.length, stub.hooks().length], [["work@example.com"], 1, 0], "who heard it go down"); stub.reset();
    shop.setMode("ok"); await checkNow("Shop front"); await until("recovery email", () => about("Shop front").emails.length === 1); await sleep(3000); same([about("Shop front").emails.length, about("Shop front").sms.length], [1, 0], "who heard it come back");
    await go("/notifications"); await flip(channel("Account email").getByRole("switch", { name: "Account email on" }), true); await flip(channel("SMS").getByRole("switch", { name: "Comes back" }), true);
  });

  section("Ways to fail"); stub.reset();
  const failing: [New, string, string | RegExp][] = [
    [{ target: `${misc.url}/500`, name: "Error 500" }, "Down", "HTTP 500 received, expected 200-299"],
    [{ target: `${misc.url}/404`, name: "Error 404" }, "Down", "HTTP 404 received, expected 200-299"],
    [{ target: `${misc.url}/timeout`, name: "Never answers", timeout: 1 }, "Down", "No complete response within 1 s"],
    [{ target: `${misc.url}/slow?ms=600`, name: "Slow site", slowAbove: 200 }, "Slow", "Responding, but slowly"],
    [{ target: `${misc.url}/reset`, name: "Hangs up" }, "Down", "The server closed the connection unexpectedly"],
    [{ target: `${misc.url}/words`, name: "Missing words", keyword: "Checkout" }, "Down", `Response doesn't contain "Checkout"`],
    [{ target: `${misc.url}/words`, name: "Forbidden words", keyword: "Welcome", absent: true }, "Down", `Response contains "Welcome"`],
    [{ target: `${misc.url}/json`, name: "Wrong JSON", json: ["queue.depth", "is below", "5"] }, "Down", "Expected queue.depth to be below 5, got 7"],
    [{ target: `${misc.url}/words`, name: "Not JSON", json: ["status", "equals", "healthy"] }, "Down", "Response isn't valid JSON"],
    [{ type: "Port", target: `127.0.0.1:${closedPort}`, name: "Closed port" }, "Down", "Connection refused by the server"],
  ];
  for (const [o, status, why] of failing) await step(`${o.name}: ${status}, "${why}"`, async () => { await addMonitor({ ...o, quiet: true, tags: "failing" }); await shows(status, why); });
  await step("monitors told to use no channels sent nothing", async () => { await sleep(2000); same(stub.calls.length, 0, `alerts sent (${stub.emails().map((e) => e.subject).join("; ")})`); same(await count("incidents where resolved_at is null"), 9, "open incidents"); });

  section("Ways to pass"); await clearLimits();
  await step("keyword and JSON rules that hold", async () => {
    await addMonitor({ target: `${misc.url}/words`, name: "Right words", keyword: "Welcome", quiet: true }); await shows("Up", "Responding normally");
    await addMonitor({ target: `${misc.url}/json`, name: "Right JSON", json: ["status", "equals", "healthy"], quiet: true }); await shows("Up", "Responding normally");
  });
  await step("a port monitor", async () => { await addMonitor({ type: "Port", target: `127.0.0.1:${misc.port}`, name: "Open port", quiet: true }); await shows("Up", "Responding normally"); });
  await step("a port monitor without a port is refused", async () => { await fillMonitor({ type: "Port", target: "db.example.com", name: "No port" }); expectHttp(422, /monitors$/); await button("Add monitor").click(); await page.getByText("Use host:port").first().waitFor(); });
  await step("a DNS monitor: bad domains refused, a good one saved with its record type", async () => {
    await fillMonitor({ type: "DNS record", target: "1.2.3.4", name: "Mail record", quiet: true }); expectHttp(422, /monitors$/, 2); await button("Add monitor").click(); await page.getByText("Enter a domain name").first().waitFor();
    await page.getByLabel("Domain").fill("server.internal"); await button("Add monitor").click(); await page.getByText("Local and internal hostnames can't be monitored").first().waitFor();
    await page.getByLabel("Domain").fill("example.com"); await page.getByLabel("Record type").selectOption("MX"); await page.getByLabel("Expected value").fill("mail.example.com"); await button("Add monitor").click();
    await page.waitForURL(/\/monitors\/[0-9a-f-]{36}$/); ids["Mail record"] = page.url().split("/").pop()!; await page.getByRole("heading", { level: 1, name: "Mail record" }).waitFor();
    same((await q("select type, target, dns_record_type r, dns_expected e from monitors where id = $1", [ids["Mail record"]]))[0], { type: "dns", target: "example.com", r: "MX", e: "mail.example.com" }, "saved");
    await until("a recorded result", async () => (await checksOf("Mail record")) > 0, 20_000); await sleep(500);
    console.log(`        (no DNS here, so its result is not judged: ${JSON.stringify((await q("select error_code, error_message from checks where monitor_id = $1 limit 1", [ids["Mail record"]]))[0])})`);
  });
  const SECRET = "Bearer s3cr3t-value-42", lastHeaders = (path: string) => misc.seen.filter((s) => s.path === path).at(-1)?.headers;
  await step("a custom header is sent, and never shown again", async () => {
    await addMonitor({ target: `${misc.url}/with-header`, name: "Private API", header: ["X-Api-Token", SECRET], quiet: true }); await shows("Up", "Responding normally"); same(lastHeaders("/with-header")?.["x-api-token"], SECRET, "header received by the site");
    const bodies: string[] = [], keep = (r: import("playwright-core").Response) => { if (r.url().includes("/api/v1/")) void r.text().then((t) => bodies.push(t), () => {}); }; page.on("response", keep);
    await page.getByRole("link", { name: "Edit" }).click(); await page.waitForURL("**/edit"); await page.getByLabel("Header name").waitFor(); await sleep(500); page.off("response", keep);
    same([await page.getByLabel("Header name").inputValue(), await page.getByLabel("Header value").inputValue(), await page.getByLabel("Header value").getAttribute("placeholder")], ["X-Api-Token", "", "Saved. Type to replace."], "the form");
    ok(bodies.length > 0, "no API responses were looked at"); ok(!(await page.content()).includes("s3cr3t") && !bodies.some((b) => b.includes("s3cr3t")), "the saved header value came back to the browser");
    ok(!JSON.stringify(await q("select * from monitors")).includes("s3cr3t"), "the value is readable in the database");
  });
  await step("edit: new name, address, method and body take effect, and the saved header survives", async () => {
    await page.getByLabel("Name", { exact: true }).fill("Private API v2"); await page.getByLabel("Address", { exact: true }).fill(`${misc.url}/with-header-2`); await page.getByLabel("Method").selectOption("POST"); await page.getByLabel("Body").fill('{"ping":1}'); await page.getByLabel("Check every").selectOption({ label: "10 minutes" });
    await button("Save changes").click(); await page.waitForURL(/\/monitors\/[0-9a-f-]{36}$/); await page.getByRole("heading", { level: 1, name: "Private API v2" }).waitFor(); ids["Private API v2"] = ids["Private API"];
    await until("a check at the new address", () => lastHeaders("/with-header-2")); same([lastHeaders("/with-header-2")!["x-api-token"], lastHeaders("/with-header-2")!["content-length"]], [SECRET, "10"], "header and body length");
    await page.getByText("10 minutes", { exact: true }).waitFor();
  });
  await step("Try it now reports a pass and a failure without saving", async () => {
    const before = await count("monitors"); await fillMonitor({ target: `${misc.url}/trial`, name: "Trial" }); await button("Try it now").click(); await page.getByText("That works.").waitFor(); await page.getByText(/HTTP 200, in \d+ ms/).waitFor();
    await page.getByLabel("Address", { exact: true }).fill(`${misc.url}/503`); await button("Try it now").click(); await page.getByText("That check failed.").waitFor(); await page.getByText("HTTP 503 received, expected 200-299.").waitFor(); same(await count("monitors"), before, "monitors saved");
  });
  const hits = (path: string) => misc.seen.filter((s) => s.path === path).length;
  let pausedAt = 0, pausedHits = 0;
  await step("pause", async () => {
    await addMonitor({ target: `${misc.url}/pausable`, name: "Pausable", quiet: true }); await shows("Up", "Responding normally"); await checkNow("Pausable"); ok(hits("/pausable") >= 2, "Check now made no request");
    await button("Pause").click(); await shows("Paused", "Checks are paused"); same(await button("Check now").count(), 0, "Check now buttons while paused"); await sleep(1500); pausedAt = Date.now(); pausedHits = hits("/pausable"); // proved further down, after more than a full interval
  });

  section("Certificates");
  await step("a self-signed certificate is Down when a valid one is required", async () => { await addMonitor({ target: tls.url, name: "Strict TLS", quiet: true }); await shows("Down", "SSL certificate is self-signed"); });
  await step("with the rule off it's Up, and the certificate panel has the details", async () => {
    stub.reset(); await addMonitor({ target: tls.url, name: "Lenient TLS", anyCert: true }); await shows("Up", "Responding normally"); ok(tls.requests() > 0, "no request reached the TLS site");
    await page.reload(); const panel = page.locator("section").filter({ has: page.getByRole("heading", { name: "SSL certificate" }) }); await panel.getByText("Not trusted (DEPTH_ZERO_SELF_SIGNED_CERT)").waitFor(); const text = await panel.innerText();
    for (const want of ["Expires", "localhost", "Test CA", "TLSv1.3"]) ok(text.includes(want), `panel lacks ${want}: ${text}`);
  });
  await step("its coming expiry is warned about once per channel", async () => {
    const warned = () => [...about("Lenient TLS").emails.map((e) => e.subject), ...about("Lenient TLS").sms.map((s) => s.Body)]; await until("three warnings", () => warned().length === 3); ok(/expires in [45] days/.test(warned()[0]), warned()[0]);
    await checkNow("Lenient TLS"); await sleep(3000); same(warned().length, 3, "warnings after another check");
  });

  section("Planned maintenance"); await clearLimits();
  const windowRow = (title: string) => page.getByRole("listitem").filter({ hasText: title });
  const schedule = async (title: string, from: number, to: number, monitor: string) => {
    await go("/maintenance"); await button("Schedule maintenance").first().click(); const d = dialog("Schedule maintenance"); await d.getByLabel("Title").fill(title); await d.getByLabel("Starts").fill(await localTime(from)); await d.getByLabel("Ends").fill(await localTime(to)); await d.getByLabel("Description").fill("New database.");
    await d.getByLabel(monitor, { exact: true }).check(); await button("Schedule maintenance", d).click();
  };
  await step("an end before the start is refused", async () => {
    await addMonitor({ target: `${planned.url}/site`, name: "Database host" }); await shows("Up", "Responding normally");
    expectHttp(422, /maintenance$/); await schedule("Backwards", 60, 30, "Database host"); await page.getByText("The end must be after the start").waitFor(); same(await count("maintenance_windows"), 0, "windows saved");
  });
  await step("during a window the monitor shows Maintenance, and a failing site alerts nobody", async () => {
    await schedule("Database upgrade", -2, 60, "Database host"); await page.getByRole("heading", { name: "Happening now" }).waitFor(); await windowRow("Database upgrade").getByText("1 monitor").waitFor();
    const [w] = await q<{ m: string }>("select round(extract(epoch from now() - starts_at) / 60) m from maintenance_windows"); ok(Number(w.m) >= 1 && Number(w.m) <= 4, `the start time was saved ${w.m} minutes ago, not 2: time zone mix-up`);
    stub.reset(); await checkNow("Database host"); await shows("Maintenance", "In planned maintenance"); planned.setMode("503"); await checkNow("Database host"); await checkNow("Database host"); await sleep(3000); await page.reload(); await banner().getByText("Maintenance", { exact: true }).waitFor();
    same([about("Database host").emails.length, about("Database host").sms.length, await count("incidents where monitor_id = $1", [ids["Database host"]])], [0, 0, 0], "emails, texts, incidents");
  });
  await step("ending it early switches alerting back on", async () => {
    await go("/maintenance"); await button("End now", windowRow("Database upgrade")).click(); await button("End now", dialog("End maintenance now?")).click(); await page.getByRole("heading", { name: "Finished" }).waitFor();
    await checkNow("Database host"); await shows("Down", "HTTP 503 received"); await until("down alerts", () => about("Database host").emails.length === 2 && about("Database host").sms.length === 1);
    planned.setMode("ok"); await checkNow("Database host"); await shows("Up", "Responding normally"); await until("recovery alerts", () => about("Database host").emails.length === 4 && about("Database host").sms.length === 2);
  });
  await step("a future window can be edited and cancelled, and changes nothing meanwhile", async () => {
    await schedule("Next week", 7 * 1440, 7 * 1440 + 30, "Database host"); await page.getByRole("heading", { name: "Coming up" }).waitFor(); await checkNow("Database host"); await shows("Up", "Responding normally"); await go("/maintenance");
    await button("Edit", windowRow("Next week")).click(); const d = dialog("Edit maintenance"); ok(await d.getByLabel("Database host", { exact: true }).isChecked(), "the monitor should still be ticked"); await d.getByLabel("Title").fill("Next week, renamed"); await button("Save changes", d).click(); await windowRow("Next week, renamed").waitFor();
    await button("Cancel", windowRow("Next week, renamed")).click(); await button("Cancel window", dialog("Cancel this window?")).click(); await windowRow("Next week").waitFor({ state: "detached" });
  });

  section("Status page");
  const visitor = await (await newContext({ viewport: { width: 390, height: 844 } })).newPage(); // signed out, on a phone
  await step("create one, and read it signed out with the incident's description", async () => {
    await go("/status-pages"); await button("Create status page").click(); const d = dialog("Create status page"); await d.getByLabel("Title").fill("Shop status"); await d.getByLabel("Shop front", { exact: true }).check(); await d.getByLabel("Database host", { exact: true }).check(); await d.getByLabel("Description").fill("How our shop is doing."); await button("Create status page", d).click(); await page.getByText("/s/shop-status").first().waitFor();
    await go("/s/shop-status", visitor); await visitor.getByRole("heading", { level: 1, name: "Everything is working" }).waitFor();
    for (const t of ["How our shop is doing.", "Shop front was unavailable", "Checkout was unavailable.", "We rolled back a bad release."]) await visitor.getByText(t).first().waitFor();
    const html = await visitor.content(); for (const leak of ["127.0.0.1", "HTTP 500", "Restarted the web server", EMAIL]) ok(!html.includes(leak), `the public page gives away "${leak}"`);
  });
  await step("unpublish: 404 for visitors", async () => {
    const card = page.locator("main section").filter({ has: page.getByRole("heading", { name: "Shop status" }) }); await button("Edit", card).click(); const d = dialog("Edit status page"); await d.getByRole("switch", { name: "Published" }).click(); await button("Save changes", d).click(); await card.getByText("not published").waitFor();
    const t = Date.now(); await until("404", async () => (await fetch(`${APP}/s/shop-status`)).status === 404, 20_000); console.log(`        (gone ${((Date.now() - t) / 1000).toFixed(1)}s after unpublishing; pages are cached for up to 15s)`);
    expectHttp(404, /\/s\/shop-status/); same((await go("/s/shop-status", visitor))!.status(), 404, "status"); ok(!(await visitor.content()).includes("Shop front"), "the 404 still has the content");
  });
  await step("publish again, then delete: 404", async () => {
    const card = page.locator("main section").filter({ has: page.getByRole("heading", { name: "Shop status" }) }); await button("Edit", card).click(); const d = dialog("Edit status page"); await d.getByRole("switch", { name: "Published" }).click(); await button("Save changes", d).click(); await card.getByText("not published").waitFor({ state: "detached" });
    await until("200", async () => (await fetch(`${APP}/s/shop-status`)).status === 200, 20_000); await button("Delete", card).click(); await button("Delete page", dialog("Delete Shop status?")).click(); await page.getByText("No status pages yet").waitFor(); await until("404", async () => (await fetch(`${APP}/s/shop-status`)).status === 404, 20_000);
  });

  await step("a page whose only monitor is paused doesn't claim everything is working", async () => {
    await button("Create status page").click(); const d = dialog("Create status page"); await d.getByLabel("Title").fill("Paused only"); await d.getByLabel("Pausable", { exact: true }).check(); await button("Create status page", d).click(); await d.waitFor({ state: "hidden" }); await page.getByText("/s/paused-only").first().waitFor();
    await go("/s/paused-only", visitor); same(await visitor.getByRole("heading", { level: 1 }).innerText(), "Nothing is being checked right now", "headline");
  });

  section("Dashboard");
  const total = async () => count("monitors");
  await step("search, status filter and tag filter", async () => {
    await go("/dashboard"); await until("every card", async () => (await names()).length === (await total()));
    const search = page.getByLabel("Search monitors", { exact: true }), status = page.getByLabel("Filter by status"), tag = page.getByLabel("Filter by tag");
    await search.fill("private api"); await until("one card", async () => JSON.stringify(await names()) === '["Private API v2"]', 5000);
    await search.fill("zzz"); await page.getByText("No monitors match.").waitFor(); await button("Clear filters").click(); await until("every card again", async () => (await names()).length === (await total()), 5000);
    await status.selectOption("PAUSED"); await until("the paused one", async () => JSON.stringify(await names()) === '["Pausable"]', 5000); await status.selectOption("DEGRADED"); await until("the slow one", async () => JSON.stringify(await names()) === '["Slow site"]', 5000);
    await status.selectOption("DOWN"); const down = (await q<{ name: string }>("select name from monitors where status = 'DOWN' order by name")).map((r) => r.name).sort(); await until(`the ${down.length} that are down`, async () => JSON.stringify(await names()) === JSON.stringify(down), 12_000); await status.selectOption("");
    await tag.selectOption("client"); await until("the tagged one", async () => JSON.stringify(await names()) === '["Shop front"]', 5000); await tag.selectOption("");
  });
  await step("Ctrl+K finds a monitor and opens it", async () => {
    await page.keyboard.press("Control+k"); const d = dialog("Go to"); await d.getByRole("combobox").fill("right js"); await d.getByRole("option", { name: /Right JSON/ }).waitFor(); await page.keyboard.press("Enter"); await page.waitForURL(`**/monitors/${ids["Right JSON"]}`); await page.getByRole("heading", { level: 1, name: "Right JSON" }).waitFor();
    await page.keyboard.press("Control+k"); await dialog("Go to").getByRole("combobox").fill("analyt"); await page.keyboard.press("Enter"); await page.waitForURL("**/analytics"); await page.keyboard.press("Control+k"); await dialog("Go to").waitFor(); await page.keyboard.press("Escape"); await dialog("Go to").waitFor({ state: "detached" });
  });
  const pick = async (...list: string[]) => { for (const n of list) await until(`one ${n} card`, async () => (await card(n).count()) === 1, 5000); for (const n of list) await page.getByRole("checkbox", { name: `Select ${n}`, exact: true }).click(); await page.getByText(`${list.length} selected`).waitFor(); };
  const state = async (...list: string[]) => (await q<{ status: string }>("select status from monitors where id = any($1) order by name", [list.map((n) => ids[n])])).map((r) => r.status);
  await step("bulk pause and resume", async () => {
    await go("/dashboard"); await pick("Right words", "Open port"); await button("Pause").click(); await toast("Monitors paused"); for (const n of ["Right words", "Open port"]) await card(n).getByText("Paused", { exact: true }).waitFor(); same(await state("Right words", "Open port"), ["PAUSED", "PAUSED"], "in the database");
    await pick("Right words", "Open port"); await button("Resume").click(); await toast("Monitors resumed"); for (const n of ["Right words", "Open port"]) await card(n).getByText("Up", { exact: true }).waitFor({ timeout: 25_000 });
  });
  await step("bulk tag and group", async () => {
    await pick("Right words", "Open port"); await button("Tag").click(); await page.getByLabel("Tag", { exact: true }).fill("bulk-tag"); await button("Add tag").click(); for (const n of ["Right words", "Open port"]) await card(n).getByText("bulk-tag").waitFor();
    await dialog("Add a tag").waitFor({ state: "detached" }); await pick("Right words", "Open port"); await button("Group").click(); await page.getByLabel("Group name").fill("Bulk group"); await button("Move monitors").click(); await page.getByRole("heading", { name: "Bulk group" }).waitFor();
    const group = page.locator("section").filter({ has: page.getByRole("heading", { name: "Bulk group" }) }); await until("both cards in the group", async () => (await group.getByRole("article").count()) === 2, 8000);
  });
  await step("bulk delete", async () => {
    const before = await total(); await dialog("Move to a group").waitFor({ state: "detached" }); await pick("Right words", "Open port"); await button("Delete").click(); const d = dialog("Delete 2 monitors?"); await button("Keep", d).click(); await d.waitFor({ state: "detached" }); same(await total(), before, "after choosing Keep");
    await button("Delete").click(); await button("Delete monitors", dialog("Delete 2 monitors?")).click(); await card("Right words").waitFor({ state: "detached" }); same(await total(), before - 2, "monitors left"); same(await count("checks where monitor_id = any($1)", [[ids["Right words"], ids["Open port"]]]), 0, "their checks");
  });
  await step("delete one from its card", async () => {
    await button("Delete Forbidden words").click(); await button("Delete monitor", dialog("Delete Forbidden words?")).click(); await card("Forbidden words").waitFor({ state: "detached" }); expectHttp(404, new RegExp(`monitors/${ids["Forbidden words"]}`), 20); await go(`/monitors/${ids["Forbidden words"]}`); await page.getByText("Monitor not found").waitFor(); await go("/dashboard"); expected = [];
  });
  await step("nothing was checked while paused, and resuming starts again", async () => {
    await sleep(Math.max(0, 75_000 - (Date.now() - pausedAt))); ok(hits("/words") > 0, "the worker was idle"); same(hits("/pausable"), pausedHits, `requests during ${Math.round((Date.now() - pausedAt) / 1000)}s of pause (checked every 60s)`);
    await go(`/monitors/${ids.Pausable}`); await button("Resume").click(); await shows("Up", "Responding normally"); ok(hits("/pausable") > pausedHits, "no request after resuming");
  });

  section("Numbers and exports");
  await step("analytics renders with data for each range", async () => {
    await go("/analytics");
    for (const [label, key] of [["7 days", "7d"], ["90 days", "90d"], ["1 year", "1y"], ["30 days", "30d"]] as const) {
      const r = page.waitForResponse((x) => x.url().includes(`/analytics?range=${key}`), { timeout: 8000 }).catch(() => null); await page.getByRole("radio", { name: label }).click(); const res = await r; if (key !== "30d") same(res?.status(), 200, `${label} request`);
      same(await page.getByRole("radio", { name: label }).getAttribute("aria-checked"), "true", `${label} selected`); await sleep(1300); const text = await page.locator("main").innerText(), [{ n }] = await q<{ n: string }>("select count(*) n from incidents");
      const shown = await page.locator("dl > div").filter({ hasText: "Incidents" }).locator("dd").first().innerText(); same(shown, n, `${label}: incidents shown`); ok(!text.includes("NaN") && !text.includes("undefined") && !text.includes("Invalid Date"), `${label}: broken value in ${text}`); ok(/Uptime\s+\d/.test(text), `${label}: no uptime figure`);
      same(await page.locator(".recharts-surface").count(), 2, `${label}: charts drawn`); ok(await page.locator(".recharts-area-area, .recharts-area-dot").count(), `${label}: nothing drawn for response time`); ok(await page.locator(".recharts-bar-rectangle path").count(), `${label}: nothing drawn for downtime`);
      const utc = new Date().toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }); ok(text.includes(utc), `${label}: Month by month lacks ${utc}, the month all these checks ran in: ${text.slice(text.indexOf("Month by month"))}`); ok(text.includes("Wrong status code"), `${label}: causes missing`);
    }
  });
  await step("a monitor's response chart renders for each range", async () => {
    await go(`/monitors/${ids["Shop front"]}`); for (const label of ["Day", "Week", "Month", "90 days", "Year"]) { await page.getByRole("radio", { name: label, exact: true }).click(); await sleep(700); ok(await page.locator(".recharts-area-area, .recharts-area-dot").count(), `${label}: nothing drawn`); }
    await page.getByRole("button", { name: /HTTP 500 received/ }).last().click(); const d = dialog("Check failed"); await d.getByText("(HTTP_STATUS)").waitFor(); await d.getByText("Where the time went").waitFor(); await button("Close", d).click();
  });
  await step("days are named the same as they were counted (UTC), even for someone in New York", async () => {
    const today = new Date().toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" }), strip = page.getByRole("img", { name: /^Daily uptime for 90 days/ }); await strip.locator("span[style]").last().hover(); await strip.getByText(new RegExp(`^${today}: Down for`)).waitFor();
    await go("/analytics"); await page.getByRole("radio", { name: "7 days" }).click(); await sleep(1300); const short = new Date().toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }); same(await page.locator(".recharts-xAxis-tick-labels").evaluateAll((l) => l.map((x) => x.textContent)), [short, short], "chart days"); await go(`/monitors/${ids["Shop front"]}`);
  });
  const download = async (click: () => Promise<void>) => { const [d] = await Promise.all([page.waitForEvent("download"), click()]); return { name: d.suggestedFilename(), rows: readFileSync(await d.path(), "utf8").split("\r\n") }; };
  await step("CSV exports download with real rows", async () => {
    const a = await download(() => page.getByRole("link", { name: "CSV", exact: true }).click()); same([a.name, a.rows[0]], ["checks.csv", "checkedAt,ok,status,httpStatus,responseMs,errorCode,errorMessage,ip,region"], "checks file"); ok(Math.abs(a.rows.length - 1 - (await checksOf("Shop front"))) <= 1, `${a.rows.length - 1} rows`); ok(a.rows.some((r) => r.includes(",false,DOWN,500,")), "no failed check in the file");
    await go("/incidents"); const b = await download(() => page.getByRole("link", { name: "Export CSV" }).click()); same(b.name, "incidents.csv", "incidents file"); same(b.rows.length - 1, await count("incidents"), "incident rows"); ok(b.rows.some((r) => r.startsWith("Shop front,") && r.includes("Checkout was unavailable.")), "the described incident isn't in the file");
  });

  section("API keys");
  const api = (key: string, path: string, method = "GET") => fetch(`${APP}/api/v1${path}`, { method, headers: { authorization: `Bearer ${key}` } });
  const makeKey = async (name: string, access: string) => { await button("Create API key").first().click(); await page.getByLabel("Name", { exact: true }).fill(name); await page.getByLabel("Access").selectOption({ label: access }); await button("Create API key", dialog("Create API key")).click(); const d = dialog("Copy your key now"), key = (await d.locator("code").innerText()).trim(); await button("Close", d).click(); await d.waitFor({ state: "detached" }); return key; };
  await step("create, use, refuse a write with a read-only key, revoke", async () => {
    await go("/developers"); const read = await makeKey("Reader", "Read only"), write = await makeKey("Writer", "Read and write"); ok(/^upk_/.test(read) && read !== write, "odd keys"); await page.reload(); await page.getByText("Reader").waitFor(); ok(!(await page.content()).includes(read), "the key is shown again");
    const list = (await (await api(read, "/monitors")).json()) as unknown[]; same(list.length, await total(), "monitors through the API"); const no = await api(read, `/monitors/${ids["Right JSON"]}/pause`, "POST"); same([no.status, ((await no.json()) as { error: string }).error], [403, "This API key is read-only"], "write with the read-only key"); same(await state("Right JSON"), ["UP"], "state after the refusal");
    same((await api(write, `/monitors/${ids["Right JSON"]}/pause`, "POST")).status, 200, "write with the write key"); same(await state("Right JSON"), ["PAUSED"], "state after the write"); await api(write, `/monitors/${ids["Right JSON"]}/resume`, "POST"); same((await api(write, "/account")).status, 403, "account through a key");
    await page.reload(); const row = page.getByRole("listitem").filter({ hasText: "Reader" }); await row.getByText(/^Used/).waitFor(); await button("Revoke", row).click(); await button("Revoke key", dialog("Revoke Reader?")).click(); await row.waitFor({ state: "detached" }); same([(await api(read, "/monitors")).status, (await api(write, "/monitors")).status], [401, 200], "revoked key, other key");
  });

  section("When the worker dies");
  await step("kill -9 mid-check, start another: every monitor carries on, nothing is alerted twice", async () => {
    stub.reset(); await until("a check in progress", async () => (await count("monitors where lease_until > now()")) > 0, 70_000); await stop(worker, "SIGKILL"); const stuck = await q<{ name: string }>("select name from monitors where lease_until > now()");
    const [{ t }] = await q<{ t: Date }>("select now() t"); await sleep(3000); same(await count("checks where checked_at > $1", [t]), 0, "checks with no worker"); worker = start(WORKER); const active = "monitors m where status <> 'PAUSED' and interval_seconds = 60", want = await count(active);
    await until(`new checks of all ${want} one-minute monitors`, async () => (await count(`${active} and exists (select 1 from checks c where c.monitor_id = m.id and c.checked_at > $1)`, [t])) === want, 110_000); console.log(`        (killed while holding: ${stuck.map((s) => s.name).join(", ") || "nothing"})`);
    await until("health", healthy, 60_000); same(stub.calls.length, 0, "alerts sent because of the restart"); shop.setMode("500"); await until("an outage noticed by the new worker, with no page asking", () => about("Shop front").emails.length === 2, 90_000); shop.setMode("ok"); await until("and its recovery", () => about("Shop front").emails.length === 4, 90_000);
  });

  section("Every page, both sizes");
  let incidentId = "";
  await step("set up awkward content: a long unbroken name, address and incident text", async () => {
    await clearLimits(); await addMonitor({ target: `${misc.url}/500/${"averyveryverylongpath".repeat(8)}`, name: "W".repeat(60) + " long name", tags: "a-rather-long-tag-name-indeed, second-long-tag-name-here", group: "G".repeat(50), quiet: true }); await shows("Up", "Responding normally");
    incidentId = (await q<{ id: string }>("select id from incidents where monitor_id = $1 and description is not null", [ids["Shop front"]]))[0].id; await go(`/incidents/${incidentId}`); await page.getByLabel("Add a note").fill(`https://example.com/${"x".repeat(200)}`); await button("Add note").click(); await page.getByRole("listitem").filter({ hasText: "xxxx" }).first().waitFor();
    await schedule("M".repeat(70), 5000, 5060, "Database host"); await windowRow("MMMM").waitFor(); await go("/status-pages"); await button("Create status page").click(); const d = dialog("Create status page"); await d.getByLabel("Title").fill("Everything we run"); await d.getByLabel("Description").fill("D".repeat(200)); await button("Select all", d).click(); await button("Create status page", d).click(); await page.getByText("/s/everything-we-run").first().waitFor();
    await go("/developers"); await makeKey("K".repeat(60), "Read only"); await go("/notifications"); await button(/^Webhook/).click(); const w = dialog("Add Webhook"); await w.getByLabel("Address").fill(`${stub.url}/hook`); await w.getByLabel("Name").fill("C".repeat(60)); await button("Add channel", w).click(); await channel("C".repeat(60)).waitFor();
    await go(`/incidents/${incidentId}`); await page.getByLabel("What happened").waitFor(); await until("the saved text", async () => (await page.getByLabel("What happened").inputValue()) !== "", 5000); await page.getByLabel("What happened").fill(`Checkout was unavailable. ${"P".repeat(200)}`); await button("Save incident").click(); await toast("Incident saved");
  });
  const long = () => ids["W".repeat(60) + " long name"];
  const pages = (): [string, string][] => [["/dashboard", "dashboard"], ["/monitors/new", "add monitor"], [`/monitors/${ids["Shop front"]}`, "monitor"], [`/monitors/${long()}`, "monitor, long name"], [`/monitors/${ids["Lenient TLS"]}`, "monitor, TLS"], [`/monitors/${ids["Private API"]}/edit`, "edit monitor"], ["/incidents", "incidents"], [`/incidents/${incidentId}`, "incident"],
    ["/analytics", "analytics"], ["/notifications", "notifications"], ["/maintenance", "maintenance"], ["/status-pages", "status pages"], ["/developers", "developers"], ["/settings", "settings"], ["/docs", "API docs"], ["/", "home"], ["/s/everything-we-run", "public status page"]];
  /** Anything wider than the screen, and what's causing it. Content inside its own scroller or clipped box is fine. */
  const overflow = (p: Page, width: number) => p.evaluate((w) => {
    const wide = document.documentElement.scrollWidth, out: string[] = [];
    if (wide > w) out.push(`the page is ${wide}px wide`);
    for (const el of document.querySelectorAll("main *, header *")) {
      const r = el.getBoundingClientRect(); if (!r.width || !r.height || r.right <= w + 1) continue;
      let clipped = false; for (let a = el.parentElement; a && a !== document.documentElement; a = a.parentElement) if (getComputedStyle(a).overflowX !== "visible" && a.getBoundingClientRect().right <= w + 1) { clipped = true; break; }
      if (!clipped && !el.closest("[aria-hidden]")) out.push(`<${el.tagName.toLowerCase()} class="${String(el.getAttribute("class")).slice(0, 60)}"> reaches ${Math.round(r.right)}px: ${(el.textContent ?? "").slice(0, 40)}`);
    }
    return out.slice(0, 4);
  }, width);
  const settle = async (p: Page) => { await until("loading to finish", async () => !(await p.locator(".skeleton").count()), 12_000); await sleep(900); };
  for (const [path, name] of pages()) await step(`desktop: ${name}`, async () => { same((await go(path))!.status(), 200, "status"); await settle(page); same(await overflow(page, 1360), [], "overflow"); });
  const phone = await newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, storageState: await owner.storageState() }), desk = page;
  page = await phone.newPage(); page.setDefaultTimeout(15_000);
  for (const [path, name] of pages()) await step(`390x844: ${name}`, async () => {
    same((await go(path))!.status(), 200, "status"); await settle(page); if (path === "/monitors/new") { await openMore(); await button("Add header").click(); await button("Add JSON rule").click(); await sleep(500); }
    await page.screenshot({ path: `${OUT}/features-phone-${name.replace(/\W+/g, "-")}.png`, fullPage: true }); same(await overflow(page, 390), [], "overflow");
  });
  await step("390x844: the menu and the bulk bar fit", async () => {
    await go("/dashboard"); await settle(page); await button("Open menu").click(); await page.getByRole("link", { name: "Developers" }).last().waitFor(); await sleep(400); same(await overflow(page, 390), [], "menu overflow"); await page.getByRole("link", { name: "Developers" }).last().click(); await page.waitForURL("**/developers");
    await go("/dashboard"); await settle(page); await page.getByRole("checkbox", { name: "Select Shop front", exact: true }).click(); const bar = page.locator(".glass.fixed"); await bar.waitFor(); await sleep(500); const b = (await bar.boundingBox())!; ok(b.x >= 0 && b.x + b.width <= 390, `bulk bar spans ${b.x} to ${b.x + b.width}`);
    const nav = (await page.getByRole("navigation", { name: "Shortcuts" }).boundingBox())!; ok(b.y + b.height <= nav.y + 1, "the bulk bar is under the bottom navigation");
  });
  await step("390x844: dialogs fit, even about a monitor with a long name", async () => {
    const fits = async (name: string | RegExp) => { const d = dialog(name); await d.waitFor(); await sleep(500); same(await d.evaluate((e) => e.scrollWidth - e.clientWidth), 0, `sideways scroll in "${name}"`); same(await overflow(page, 390), [], `overflow behind "${name}"`); await button("Close", d).click(); await d.waitFor({ state: "detached" }); };
    await go("/dashboard"); await settle(page); await button(/^Delete W{60}/).click(); await fits(/^Delete W{60}/); await go("/maintenance"); await button("Schedule maintenance").click(); await fits("Schedule maintenance"); await go("/status-pages"); await button("Create status page").click(); await fits("Create status page");
    await go("/notifications"); for (const t of ["Email", "SMS", "Discord", "Telegram", "Slack", "Webhook"]) { await button(new RegExp(`^${t}`)).click(); await fits(`Add ${t}`); } await button("Remove", channel("C".repeat(60))).click(); await fits(/^Remove C{60}/); await go(`/monitors/${long()}`); await page.locator("main ul button").first().click(); await fits("Check passed");
  });
  await phone.close(); page = desk;

  section("Sign-ups closed, and goodbye");
  await step("REGISTRATION_OPEN=false hides sign-up and refuses it, but lets people log in", async () => {
    await page.goto("about:blank"); await visitor.goto("about:blank"); await stop(web); web = start(WEB, { REGISTRATION_OPEN: "false" }); await until("the restarted server", healthy, 60_000); await clearLimits();
    await go("/", visitor); await visitor.getByRole("link", { name: "Log in" }).first().waitFor(); same([await visitor.getByRole("link", { name: "Sign up" }).count(), await visitor.locator('a[href="/register"]').count()], [0, 0], "sign-up links on the home page"); await go("/login", visitor); await visitor.getByLabel("Email").waitFor(); same(await visitor.locator('a[href="/register"]').count(), 0, "sign-up links on the login page");
    await go("/register", visitor); await visitor.getByText("Sign-ups are closed").waitFor(); same(await visitor.getByRole("textbox").count(), 0, "inputs on /register"); expectHttp(403, /auth\/register/);
    const r = await visitor.evaluate(async () => { const x = await fetch("/api/v1/auth/register", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Sneaky", email: "sneaky@example.com", password: "long enough password" }) }); return [x.status, (await x.json()).error]; }); same(r, [403, "Registration is closed on this server"], "a direct request"); same(await count("users"), 1, "accounts");
    await logIn(EMAIL, password, visitor); await visitor.waitForURL("**/dashboard"); await go("/settings", visitor); await visitor.getByText("Closed", { exact: true }).waitFor(); await button("Log out everywhere else", visitor).waitFor(); await visitor.context().close();
  });
  await step("delete the account: wrong password refused, then everything goes", async () => {
    await go("/settings"); await button("Delete account").click(); const d = dialog("Delete your account?"); expectHttp(400, /account$/); await d.getByLabel("Enter your password to confirm").fill("wrong password"); await button("Delete account", d).click(); await d.getByText("Your password is incorrect").waitFor(); same(await count("users"), 1, "accounts after a wrong password");
    await d.getByLabel("Enter your password to confirm").fill(password); await button("Delete account", d).click(); await page.waitForURL(`${APP}/`); await sleep(2500);
    for (const t of ["users", "sessions", "monitors", "checks", "check_rollups", "incidents", "incident_events", "channels", "notification_deliveries", "maintenance_windows", "status_pages", "api_keys", "ssl_certificates"]) same(await count(t), 0, `rows left in ${t}`);
    const seen = misc.seen.length; await sleep(5000); same(misc.seen.length, seen, "requests after deletion"); expectHttp(401, /auth\/login/); await logIn(EMAIL, password); await page.getByText("Email or password is incorrect").waitFor();
  });
  await step("no unexpected page, console or CSP errors anywhere", async () => { ok(!unexpected.length, `${unexpected.length} found:\n${[...new Set(unexpected)].join("\n")}`); });
} catch (e) { failures.push("the run itself"); console.error("\nThe run stopped early:", e); }
finally { await browser!?.close().catch(() => {}); await Promise.all([...procs].map((p) => stop(p))); await pool!?.end().catch(() => {}); await Promise.all([shop, planned, misc, stub, tls].map((s) => s.close())); }
if (failures.length && unexpected.length) console.log(`\nUnexpected browser errors:\n${[...new Set(unexpected)].join("\n")}`);
console.log(`\n${passed} passed, ${failures.length} failed${failures.length ? `:\n  ${failures.join("\n  ")}` : ""}`);
process.exit(failures.length ? 1 : 0);
