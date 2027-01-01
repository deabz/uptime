/** Pure up/down decision logic: no I/O, so every path is easy to test. */
export type Status = "UP" | "DOWN" | "DEGRADED" | "PAUSED" | "PENDING" | "MAINTENANCE";

export type State = {
  status: Status; consecutiveFailures: number; consecutiveSuccesses: number;
  firstFailureAt: Date | null; firstSuccessAt: Date | null;
};
export type Rules = { failureThreshold: number; recoveryThreshold: number; intervalSeconds: number; retryIntervalSeconds: number; degradedMs: number | null };
export type Input = { ok: boolean; responseMs: number | null; at: Date; incidentOpen: boolean; inMaintenance: boolean };

export type Decision = State & {
  /** What happened: `unconfirmed` means we're still deciding, so time isn't counted yet. */
  outcome: "up" | "unconfirmed" | "opened" | "still_down" | "recovering" | "resolved" | "maintenance";
  nextCheckSeconds: number;
};

export function decide(s: State, r: Rules, i: Input): Decision {
  const healthy: Status = r.degradedMs && i.responseMs !== null && i.responseMs > r.degradedMs ? "DEGRADED" : "UP";
  const normal = r.intervalSeconds;
  const retry = Math.min(r.retryIntervalSeconds, r.intervalSeconds);
  const clear = { consecutiveFailures: 0, consecutiveSuccesses: 0, firstFailureAt: null, firstSuccessAt: null };

  if (i.inMaintenance) {
    // Failures are expected here, so they never open an incident. A success
    // still closes one that was open before the window began.
    const resolved = i.ok && i.incidentOpen;
    return { ...clear, status: "MAINTENANCE", firstSuccessAt: resolved ? i.at : null, outcome: resolved ? "resolved" : "maintenance", nextCheckSeconds: normal };
  }

  if (i.ok) {
    const successes = s.consecutiveSuccesses + 1;
    const firstSuccessAt = s.firstSuccessAt ?? i.at;
    const base = { consecutiveFailures: 0, consecutiveSuccesses: successes, firstFailureAt: null, firstSuccessAt };
    if (!i.incidentOpen) return { ...base, status: healthy, outcome: "up", nextCheckSeconds: normal };
    if (successes >= r.recoveryThreshold) return { ...base, status: healthy, outcome: "resolved", nextCheckSeconds: normal };
    return { ...base, status: "DOWN", outcome: "recovering", nextCheckSeconds: retry };
  }

  const failures = s.consecutiveFailures + 1;
  const firstFailureAt = s.firstFailureAt ?? i.at;
  const base = { consecutiveFailures: failures, consecutiveSuccesses: 0, firstFailureAt, firstSuccessAt: null };
  if (i.incidentOpen) return { ...base, status: "DOWN", outcome: "still_down", nextCheckSeconds: normal };
  if (failures >= r.failureThreshold) return { ...base, status: "DOWN", outcome: "opened", nextCheckSeconds: normal };
  const unchanged: Status = s.status === "UP" || s.status === "DEGRADED" ? s.status : "PENDING";
  return { ...base, status: unchanged, outcome: "unconfirmed", nextCheckSeconds: retry };
}
