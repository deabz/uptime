import { and, eq, isNull, lt, lte, or, sql } from "drizzle-orm";
import { db, transaction } from "../db";
import { dbErrorReason } from "../db/explain";
import { channels, deliveries, incidentEvents, users, type Delivery } from "../db/schema";
import { env } from "../env";
import { log } from "../log";
import { rateLimit } from "../ratelimit";
import { SendError, sendToChannel } from "./providers";

const BACKOFF_SECONDS = [30, 120, 600, 1800, 7200];
export const MAX_ATTEMPTS = BACKOFF_SECONDS.length + 1;

async function claim(limit: number): Promise<Delivery[]> {
  return transaction(async (tx) => {
    const due = await tx.select({ id: deliveries.id }).from(deliveries).where(and(
      eq(deliveries.status, "pending"), lte(deliveries.nextAttemptAt, sql`now()`), or(isNull(deliveries.leaseUntil), lt(deliveries.leaseUntil, sql`now()`)),
      // "Recovered" must not overtake a "down" alert that's still being retried.
      // Each account gets a fifth of a batch, so one with many slow webhooks can't hold up everyone else's alerts.
      sql`${deliveries.id} in (select id from (
            select id, row_number() over (partition by user_id order by next_attempt_at) n from notification_deliveries r
            where status = 'pending' and next_attempt_at <= now() and (lease_until is null or lease_until < now())
              and not (kind = 'recovery' and exists (select 1 from notification_deliveries d where d.incident_id = r.incident_id
                and d.channel_id = r.channel_id and d.kind = 'down' and d.status = 'pending'))) q where n <= ${Math.ceil(limit / 5)})`,
    )).orderBy(deliveries.nextAttemptAt).limit(limit).for("update", { skipLocked: true });
    if (!due.length) return [];
    return tx.update(deliveries).set({ leaseUntil: sql`now() + interval '90 seconds'`, attempts: sql`${deliveries.attempts} + 1` })
      .where(sql`${deliveries.id} in ${due.map((d) => d.id)}`).returning();
  });
}

export async function deliver(d: Delivery): Promise<Delivery> {
  const [row] = await db().select({ ch: channels, tz: users.timezone }).from(channels).innerJoin(users, eq(users.id, channels.userId)).where(eq(channels.id, d.channelId!));
  const save = async (set: Partial<Delivery>, event?: string) => {
    const [out] = await db().update(deliveries).set({ ...set, leaseUntil: null }).where(eq(deliveries.id, d.id)).returning();
    if (event && d.incidentId) await db().insert(incidentEvents).values({ incidentId: d.incidentId, kind: "alert", message: event });
    return out;
  };
  const name = `${d.kind === "down" ? "Downtime" : d.kind === "recovery" ? "Recovery" : "Certificate"} alert to ${d.channelLabel} (${d.channelType})`;
  if (!row) return save({ status: "failed", lastError: "The channel was removed" });
  if (!row.ch.enabled && d.kind !== "test") return save({ status: "failed", lastError: "The channel was turned off before this was sent" });
  try {
    // A hard daily cap, so a flapping site can't run up an SMS bill.
    if (d.channelType === "sms" && await rateLimit(`sms:${d.userId}`, env().SMS_DAILY_LIMIT_PER_USER, 86_400))
      throw new SendError(`Daily SMS limit reached (${env().SMS_DAILY_LIMIT_PER_USER})`, true);
    if (d.channelType === "email" && await rateLimit(`email:${d.userId}`, env().EMAIL_DAILY_LIMIT_PER_USER, 86_400))
      throw new SendError(`Daily email limit reached (${env().EMAIL_DAILY_LIMIT_PER_USER})`, true);
    const providerId = await sendToChannel(row.ch, d.payload, d.id, row.tz);
    log.info({ delivery: d.id, channel: d.channelType, kind: d.kind }, "alert accepted by provider");
    return save({ status: "sent", sentAt: new Date(), providerId, lastError: null }, `${name} sent`);
  } catch (e) {
    const err = e instanceof SendError ? e : new SendError(dbErrorReason(e));
    const final = err.permanent || d.attempts >= MAX_ATTEMPTS || d.kind === "test"; // a test reports its result immediately
    log.warn({ delivery: d.id, channel: d.channelType, attempt: d.attempts, final, err: err.message }, "alert not accepted");
    if (final) return save({ status: "failed", lastError: err.message }, `${name} failed: ${err.message}`);
    const wait = Math.max(err.retryAfterSeconds ?? 0, BACKOFF_SECONDS[d.attempts - 1] ?? 7200);
    return save({ lastError: err.message, nextAttemptAt: new Date(Date.now() + wait * 1000) });
  }
}

export async function dispatchDue(limit = 25): Promise<number> {
  const due = await claim(limit);
  await Promise.all(due.map((d) => deliver(d).catch((e) => log.error({ err: dbErrorReason(e), delivery: d.id }, "could not record delivery"))));
  return due.length;
}
