import { z } from "zod";

const int = (d: number, min = 0) => z.coerce.number().int().min(min).default(d);
const bool = (d: boolean) => z.enum(["true", "false"]).default(d ? "true" : "false").transform((v) => v === "true");
const opt = z.string().optional().transform((v) => v?.trim() || undefined);

const schema = z.object({
  DATABASE_URL: z.string().min(1),
  DATABASE_SSL: bool(false),
  /** Optional CA certificate (PEM). With it, the database's identity is checked as well as encrypted. */
  DATABASE_CA: opt.transform((v) => v?.replace(/\\n/g, "\n")),
  DATABASE_POOL_MAX: int(7, 2),
  APP_URL: z.url().transform((u) => u.replace(/\/+$/, "")),
  APP_SECRET: z.string().min(32, "APP_SECRET must be at least 32 characters (run: npm run keys)"),
  REGISTRATION_OPEN: bool(true),
  /** Render puts three proxies in front: its edge, a load balancer and an internal one. Seen on a live service. */
  TRUSTED_PROXY_HOPS: int(process.env.RENDER ? 3 : 1),
  MAX_MONITORS_PER_USER: int(200, 1),

  EMAIL_FROM: opt,
  RESEND_API_KEY: opt,
  RESEND_WEBHOOK_SECRET: opt,
  RESEND_API_BASE: z.string().default("https://api.resend.com"),
  SMTP_URL: opt,

  TWILIO_ACCOUNT_SID: opt,
  TWILIO_AUTH_TOKEN: opt,
  TWILIO_FROM: opt,
  TWILIO_API_BASE: z.string().default("https://api.twilio.com"),
  EMAIL_DAILY_LIMIT_PER_USER: int(100),
  SMS_DAILY_LIMIT_PER_USER: int(20),
  SMS_DAILY_LIMIT_TOTAL: int(100),
  SMS_ALLOWED_PREFIXES: z.string().default(""),

  VAPID_PUBLIC_KEY: opt,
  VAPID_PRIVATE_KEY: opt,

  RUN_WORKER_IN_WEB: bool(false),
  WORKER_REGION: z.string().default("default"),
  CHECK_CONCURRENCY: int(50, 1),
  RAW_RETENTION_DAYS: int(30, 1),
  ROLLUP_RETENTION_DAYS: int(400, 30),
  HEARTBEAT_URL: opt,
  /** Asked before declaring an outage, to rule out this server's own connection. Empty turns it off. */
  CONNECTIVITY_CHECK_URLS: z.string().default("https://www.gstatic.com/generate_204,https://cloudflare.com/cdn-cgi/trace"),
  LOG_LEVEL: z.string().default("info"),
  /** Automated tests only: exact host:port pairs exempt from SSRF rules. Refused on https deployments. */
  UNSAFE_TEST_ALLOW_HOSTS: z.string().default(""),
}).superRefine((e, ctx) => {
  if (e.UNSAFE_TEST_ALLOW_HOSTS && e.APP_URL.startsWith("https:"))
    ctx.addIssue({ code: "custom", message: "UNSAFE_TEST_ALLOW_HOSTS must not be set on a real deployment" });
});

export type Env = z.infer<typeof schema>;
let cached: Env | undefined;

/** Parsed on first use so that `next build` doesn't need production secrets. */
export function env(): Env {
  if (cached) return cached;
  // Empty strings (common in .env files) mean "not set".
  const raw = Object.fromEntries(Object.entries(process.env).filter(([k, v]) => v !== "" || k === "CONNECTIVITY_CHECK_URLS"));
  const parsed = schema.safeParse(raw);
  if (!parsed.success)
    throw new Error("Invalid configuration:\n" + parsed.error.issues.map((i) => `  ${i.path.join(".")}: ${i.message}`).join("\n"));
  return (cached = parsed.data);
}
export const resetEnvForTests = () => { cached = undefined; };

export const emailConfigured = () => Boolean(env().EMAIL_FROM && (env().RESEND_API_KEY || env().SMTP_URL));
export const smsConfigured = () => Boolean(env().TWILIO_ACCOUNT_SID && env().TWILIO_AUTH_TOKEN && env().TWILIO_FROM);
export const pushConfigured = () => Boolean(env().VAPID_PUBLIC_KEY && env().VAPID_PRIVATE_KEY);
