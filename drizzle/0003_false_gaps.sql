-- Older versions removed their heartbeat on shutdown, so the first start of 0002 could note a gap that never happened.
DELETE FROM "monitoring_gaps" g WHERE EXISTS (SELECT 1 FROM "checks" c WHERE c."checked_at" > g."started_at" + interval '3 minutes' AND c."checked_at" < g."ended_at");
