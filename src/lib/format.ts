export function duration(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} second${s === 1 ? "" : "s"}`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} minute${m === 1 ? "" : "s"}`;
  const h = Math.floor(m / 60), rm = m % 60;
  if (h < 24) return rm ? `${h} h ${rm} min` : `${h} hour${h === 1 ? "" : "s"}`;
  const d = Math.floor(h / 24), rh = h % 24;
  return rh ? `${d} d ${rh} h` : `${d} day${d === 1 ? "" : "s"}`;
}

/** Never rounds up to 100%: a site with any downtime shouldn't claim perfection. */
export function percent(v: number | null | undefined): string {
  if (v === null || v === undefined) return "No data";
  if (v >= 100) return "100%";
  const places = v >= 99 ? 3 : 2;
  return `${Math.floor(v * 10 ** places) / 10 ** places}%`;
}

export const ms = (v: number | null | undefined) => (v === null || v === undefined ? "–" : v < 1000 ? `${Math.round(v)} ms` : `${(v / 1000).toFixed(2)} s`);

export function ago(date: string | Date | null | undefined, now = Date.now()): string {
  if (!date) return "never";
  const s = Math.round((now - +new Date(date)) / 1000);
  if (s < 5) return "just now";
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

export const dateTime = (d: string | Date, timeZone?: string) =>
  new Date(d).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone, timeZoneName: timeZone ? "short" : undefined });
export const shortTime = (d: string | Date) => new Date(d).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
export const shortDate = (d: string | Date) => new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short" });
export const host = (target: string) => { try { return new URL(target).host; } catch { return target; } };
/** Daily and longer totals are added up in UTC days. Shown in local time, they'd land on the day before for anyone west of Greenwich. */
export const shortDay = (d: string | Date) => new Date(d).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
