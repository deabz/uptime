import { sql } from "drizzle-orm";
import {
  bigserial, boolean, index, integer, jsonb, pgEnum, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid,
} from "drizzle-orm/pg-core";

const ts = (name: string) => timestamp(name, { withTimezone: true });
const id = () => uuid("id").primaryKey().defaultRandom();
const createdAt = () => ts("created_at").notNull().defaultNow();

export const monitorStatus = pgEnum("monitor_status", ["UP", "DOWN", "DEGRADED", "PAUSED", "PENDING", "MAINTENANCE"]);
export const monitorType = pgEnum("monitor_type", ["http", "tcp", "dns"]);
export const channelType = pgEnum("channel_type", ["email", "sms", "discord", "slack", "telegram", "webhook", "push"]);
export const deliveryStatus = pgEnum("delivery_status", ["pending", "sent", "delivered", "failed"]);

/* ---------------------------------------------------------------- accounts */

export const users = pgTable("users", {
  id: id(),
  email: text("email").notNull().unique(), // always stored lower-case
  name: text("name").notNull(),
  passwordHash: text("password_hash").notNull(),
  emailVerifiedAt: ts("email_verified_at"),
  timezone: text("timezone").notNull().default("Europe/London"),
  createdAt: createdAt(),
});

/** Only SHA-256 hashes of tokens are stored, so a database leak can't be replayed. */
export const sessions = pgTable("sessions", {
  tokenHash: text("token_hash").primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  userAgent: text("user_agent"),
  ip: text("ip"),
  createdAt: createdAt(),
  lastSeenAt: ts("last_seen_at").notNull().defaultNow(),
  expiresAt: ts("expires_at").notNull(),
}, (t) => [index("sessions_user_idx").on(t.userId), index("sessions_expiry_idx").on(t.expiresAt)]);

export const authTokens = pgTable("auth_tokens", {
  tokenHash: text("token_hash").primaryKey(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  kind: text("kind", { enum: ["verify_email", "reset_password"] }).notNull(),
  expiresAt: ts("expires_at").notNull(),
}, (t) => [index("auth_tokens_user_idx").on(t.userId)]);

export const apiKeys = pgTable("api_keys", {
  id: id(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  prefix: text("prefix").notNull(),
  keyHash: text("key_hash").notNull().unique(),
  scope: text("scope", { enum: ["read", "write"] }).notNull().default("read"),
  lastUsedAt: ts("last_used_at"),
  createdAt: createdAt(),
}, (t) => [index("api_keys_user_idx").on(t.userId)]);

export const rateLimits = pgTable("rate_limits", {
  key: text("key").primaryKey(),
  count: integer("count").notNull(),
  resetAt: ts("reset_at").notNull(),
});

/* ---------------------------------------------------------------- monitors */

export type JsonAssertion = { path: string; op: "eq" | "neq" | "exists" | "contains" | "gt" | "lt"; value?: string };

export const monitors = pgTable("monitors", {
  id: id(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  type: monitorType("type").notNull().default("http"),
  /** http: full URL · tcp: host:port · dns: hostname */
  target: text("target").notNull(),
  groupName: text("group_name"),
  tags: text("tags").array().notNull().default(sql`'{}'::text[]`),

  intervalSeconds: integer("interval_seconds").notNull().default(300),
  timeoutMs: integer("timeout_ms").notNull().default(10_000),
  retryIntervalSeconds: integer("retry_interval_seconds").notNull().default(30),
  failureThreshold: integer("failure_threshold").notNull().default(3),
  recoveryThreshold: integer("recovery_threshold").notNull().default(1),
  degradedMs: integer("degraded_ms").default(3000),

  method: text("method").notNull().default("GET"),
  headersEnc: text("headers_enc"), // encrypted: custom headers often hold credentials
  body: text("body"),
  expectedStatus: text("expected_status").notNull().default("200-299"),
  keyword: text("keyword"),
  keywordAbsent: boolean("keyword_absent").notNull().default(false),
  jsonAssertions: jsonb("json_assertions").$type<JsonAssertion[]>().notNull().default([]),
  followRedirects: boolean("follow_redirects").notNull().default(true),
  verifyTls: boolean("verify_tls").notNull().default(true),
  sslExpiryDays: integer("ssl_expiry_days").array().notNull().default(sql`'{30,14,7,1}'::int[]`),
  dnsRecordType: text("dns_record_type").notNull().default("A"),
  dnsExpected: text("dns_expected"),
  /** true: alert through every enabled channel. false: only those in monitor_channels. */
  notifyAll: boolean("notify_all").notNull().default(true),

  // State owned by the worker.
  status: monitorStatus("status").notNull().default("PENDING"),
  statusChangedAt: ts("status_changed_at").notNull().defaultNow(),
  consecutiveFailures: integer("consecutive_failures").notNull().default(0),
  consecutiveSuccesses: integer("consecutive_successes").notNull().default(0),
  firstFailureAt: ts("first_failure_at"),
  firstSuccessAt: ts("first_success_at"),
  /** Up/down time has been added to the rollups as far as this instant. */
  accountedAt: ts("accounted_at"),
  lastCheckedAt: ts("last_checked_at"),
  lastSuccessAt: ts("last_success_at"),
  lastFailureAt: ts("last_failure_at"),
  lastResponseMs: integer("last_response_ms"),
  lastError: text("last_error"),
  nextCheckAt: ts("next_check_at").defaultNow(),
  leaseToken: uuid("lease_token"),
  leaseUntil: ts("lease_until"),
  createdAt: createdAt(),
}, (t) => [
  index("monitors_user_idx").on(t.userId),
  index("monitors_due_idx").on(t.nextCheckAt).where(sql`${t.nextCheckAt} is not null`),
]);

export type CheckTimings = { dns?: number; connect?: number; tls?: number; firstByte?: number; download?: number };

export const checks = pgTable("checks", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  monitorId: uuid("monitor_id").notNull().references(() => monitors.id, { onDelete: "cascade" }),
  checkedAt: ts("checked_at").notNull(),
  ok: boolean("ok").notNull(),
  /** Monitor status after this check was applied. */
  status: monitorStatus("status").notNull(),
  httpStatus: integer("http_status"),
  responseMs: integer("response_ms"),
  errorCode: text("error_code"),
  errorMessage: text("error_message"),
  ip: text("ip"),
  region: text("region").notNull().default("default"),
  timings: jsonb("timings").$type<CheckTimings>(),
  redirects: jsonb("redirects").$type<string[]>(),
}, (t) => [
  index("checks_monitor_time_idx").on(t.monitorId, t.checkedAt.desc()),
  index("checks_time_idx").on(t.checkedAt),
]);

/** Hourly totals. Long-range uptime reads these, so raw checks can be pruned. */
export const rollups = pgTable("check_rollups", {
  monitorId: uuid("monitor_id").notNull().references(() => monitors.id, { onDelete: "cascade" }),
  hour: ts("hour").notNull(),
  upSeconds: integer("up_seconds").notNull().default(0),
  downSeconds: integer("down_seconds").notNull().default(0),
  maintenanceSeconds: integer("maintenance_seconds").notNull().default(0),
  checks: integer("checks").notNull().default(0),
  failures: integer("failures").notNull().default(0),
  responseCount: integer("response_count").notNull().default(0),
  responseSumMs: integer("response_sum_ms").notNull().default(0),
  responseMinMs: integer("response_min_ms"),
  responseMaxMs: integer("response_max_ms"),
}, (t) => [primaryKey({ columns: [t.monitorId, t.hour] }), index("rollups_hour_idx").on(t.hour)]);

export const sslCertificates = pgTable("ssl_certificates", {
  monitorId: uuid("monitor_id").primaryKey().references(() => monitors.id, { onDelete: "cascade" }),
  subject: text("subject").notNull(),
  issuer: text("issuer").notNull(),
  altNames: text("alt_names"),
  fingerprint: text("fingerprint").notNull(),
  protocol: text("protocol"),
  validFrom: ts("valid_from").notNull(),
  validTo: ts("valid_to").notNull(),
  trusted: boolean("trusted").notNull(),
  trustError: text("trust_error"),
  checkedAt: ts("checked_at").notNull(),
});

/* --------------------------------------------------------------- incidents */

export const incidents = pgTable("incidents", {
  id: id(),
  monitorId: uuid("monitor_id").notNull().references(() => monitors.id, { onDelete: "cascade" }),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  startedAt: ts("started_at").notNull(),
  confirmedAt: ts("confirmed_at").notNull(),
  resolvedAt: ts("resolved_at"),
  errorCode: text("error_code"),
  reason: text("reason").notNull(),
  httpStatus: integer("http_status"),
  responseMs: integer("response_ms"),
  description: text("description"),
  resolution: text("resolution"),
}, (t) => [
  // The database itself guarantees one open incident per monitor.
  uniqueIndex("incidents_one_open_idx").on(t.monitorId).where(sql`${t.resolvedAt} is null`),
  index("incidents_user_time_idx").on(t.userId, t.startedAt.desc()),
  index("incidents_monitor_time_idx").on(t.monitorId, t.startedAt.desc()),
]);

export const incidentEvents = pgTable("incident_events", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  incidentId: uuid("incident_id").notNull().references(() => incidents.id, { onDelete: "cascade" }),
  kind: text("kind", { enum: ["detected", "confirmed", "alert", "note", "recovered", "closed"] }).notNull(),
  message: text("message").notNull(),
  at: ts("at").notNull().defaultNow(),
}, (t) => [index("incident_events_idx").on(t.incidentId, t.at)]);

/* ----------------------------------------------------------- notifications */

export const channels = pgTable("channels", {
  id: id(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  type: channelType("type").notNull(),
  name: text("name").notNull(),
  configEnc: text("config_enc").notNull(), // AES-256-GCM
  label: text("label").notNull(), // safe-to-display summary, e.g. "+44 •••• 1234"
  verifiedAt: ts("verified_at"),
  codeHash: text("code_hash"),
  codeExpiresAt: ts("code_expires_at"),
  codeAttempts: integer("code_attempts").notNull().default(0),
  enabled: boolean("enabled").notNull().default(true),
  onDown: boolean("on_down").notNull().default(true),
  onRecovery: boolean("on_recovery").notNull().default(true),
  onSsl: boolean("on_ssl").notNull().default(true),
  createdAt: createdAt(),
}, (t) => [index("channels_user_idx").on(t.userId)]);

export const monitorChannels = pgTable("monitor_channels", {
  monitorId: uuid("monitor_id").notNull().references(() => monitors.id, { onDelete: "cascade" }),
  channelId: uuid("channel_id").notNull().references(() => channels.id, { onDelete: "cascade" }),
}, (t) => [primaryKey({ columns: [t.monitorId, t.channelId] })]);

export type AlertPayload = {
  kind: "down" | "recovery" | "ssl" | "test";
  monitorId?: string;
  monitorName: string;
  target: string;
  at: string;
  incidentId?: string;
  reason?: string;
  httpStatus?: number | null;
  responseMs?: number | null;
  startedAt?: string;
  downtimeSeconds?: number;
  uptime24h?: number | null;
  uptime30d?: number | null;
  sslDaysLeft?: number;
  sslValidTo?: string;
};

/** Transactional outbox: rows are written in the same transaction as the incident. */
export const deliveries = pgTable("notification_deliveries", {
  id: id(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  channelId: uuid("channel_id").references(() => channels.id, { onDelete: "cascade" }),
  monitorId: uuid("monitor_id").references(() => monitors.id, { onDelete: "set null" }),
  incidentId: uuid("incident_id").references(() => incidents.id, { onDelete: "set null" }),
  kind: text("kind", { enum: ["down", "recovery", "ssl", "test"] }).notNull(),
  channelType: channelType("channel_type").notNull(),
  channelLabel: text("channel_label").notNull(),
  payload: jsonb("payload").$type<AlertPayload>().notNull(),
  dedupeKey: text("dedupe_key").notNull().unique(), // blocks duplicate alerts
  status: deliveryStatus("status").notNull().default("pending"),
  attempts: integer("attempts").notNull().default(0),
  nextAttemptAt: ts("next_attempt_at").notNull().defaultNow(),
  leaseUntil: ts("lease_until"),
  providerId: text("provider_id"),
  lastError: text("last_error"),
  sentAt: ts("sent_at"),
  createdAt: createdAt(),
}, (t) => [
  index("deliveries_due_idx").on(t.nextAttemptAt).where(sql`${t.status} = 'pending'`),
  index("deliveries_user_time_idx").on(t.userId, t.createdAt.desc()),
  index("deliveries_provider_idx").on(t.providerId),
]);

/* --------------------------------------------- maintenance & status pages */

export const maintenanceWindows = pgTable("maintenance_windows", {
  id: id(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  title: text("title").notNull(),
  description: text("description"),
  startsAt: ts("starts_at").notNull(),
  endsAt: ts("ends_at").notNull(),
  createdAt: createdAt(),
}, (t) => [index("maintenance_user_idx").on(t.userId, t.endsAt)]);

export const maintenanceMonitors = pgTable("maintenance_monitors", {
  windowId: uuid("window_id").notNull().references(() => maintenanceWindows.id, { onDelete: "cascade" }),
  monitorId: uuid("monitor_id").notNull().references(() => monitors.id, { onDelete: "cascade" }),
}, (t) => [primaryKey({ columns: [t.windowId, t.monitorId] }), index("maintenance_monitor_idx").on(t.monitorId)]);

export const statusPages = pgTable("status_pages", {
  id: id(),
  userId: uuid("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  slug: text("slug").notNull().unique(),
  title: text("title").notNull(),
  description: text("description"),
  accent: text("accent").notNull().default("#8b6cff"),
  logoUrl: text("logo_url"),
  websiteUrl: text("website_url"),
  published: boolean("published").notNull().default(true),
  createdAt: createdAt(),
}, (t) => [index("status_pages_user_idx").on(t.userId)]);

export const statusPageMonitors = pgTable("status_page_monitors", {
  pageId: uuid("page_id").notNull().references(() => statusPages.id, { onDelete: "cascade" }),
  monitorId: uuid("monitor_id").notNull().references(() => monitors.id, { onDelete: "cascade" }),
  position: integer("position").notNull().default(0),
}, (t) => [primaryKey({ columns: [t.pageId, t.monitorId] })]);

/* ------------------------------------------------------------ operations */

export const workerHeartbeats = pgTable("worker_heartbeats", {
  workerId: text("worker_id").primaryKey(),
  region: text("region").notNull(),
  startedAt: ts("started_at").notNull(),
  lastBeatAt: ts("last_beat_at").notNull(),
  lastTickAt: ts("last_tick_at"),
  checksRun: integer("checks_run").notNull().default(0),
  inFlight: integer("in_flight").notNull().default(0),
});

/** Stretches when no worker was running, for example while a free host was asleep. */
export const monitoringGaps = pgTable("monitoring_gaps", {
  id: bigserial("id", { mode: "number" }).primaryKey(),
  startedAt: ts("started_at").notNull(),
  endedAt: ts("ended_at").notNull(),
}, (t) => [index("monitoring_gaps_idx").on(t.endedAt)]);

export type Monitor = typeof monitors.$inferSelect;
export type Channel = typeof channels.$inferSelect;
export type Delivery = typeof deliveries.$inferSelect;
export type Incident = typeof incidents.$inferSelect;
export type User = typeof users.$inferSelect;
