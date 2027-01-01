import { BRAND } from "../../lib/brand";
import { dateTime, duration, host, ms, percent } from "../../lib/format";
import type { AlertPayload } from "../db/schema";
import { env } from "../env";

const esc = (s: unknown) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const COLOURS = { down: "#ff5c6c", recovery: "#35c98a", ssl: "#f2b04a", test: "#8b6cff" } as const;

export const links = (p: AlertPayload) => {
  const base = env().APP_URL;
  return { incident: p.incidentId ? `${base}/incidents/${p.incidentId}` : undefined, monitor: p.monitorId ? `${base}/monitors/${p.monitorId}` : `${base}/dashboard` };
};

export function subject(p: AlertPayload): string {
  switch (p.kind) {
    case "down": return `Down: ${p.monitorName}${p.httpStatus ? ` (HTTP ${p.httpStatus})` : ""}`;
    case "recovery": return `Recovered: ${p.monitorName} is back online`;
    case "ssl": return p.sslDaysLeft! < 0 ? `SSL certificate expired: ${p.monitorName}` : `SSL certificate expires in ${p.sslDaysLeft} day${p.sslDaysLeft === 1 ? "" : "s"}: ${p.monitorName}`;
    case "test": return `Test alert from ${BRAND}`;
  }
}

/** Label/value pairs shared by every rich channel. */
export function facts(p: AlertPayload, tz = "Europe/London"): [string, string][] {
  const when = (d?: string) => (d ? dateTime(d, tz) : "");
  const f: [string, string | false | null | undefined][] =
    p.kind === "down" ? [
      ["Website", p.monitorName], ["Address", p.target], ["Status", "DOWN"], ["Down since", when(p.at)], ["HTTP status", p.httpStatus ? String(p.httpStatus) : false],
      ["Reason", p.reason], ["Response time", p.responseMs ? ms(p.responseMs) : false],
    ] : p.kind === "recovery" ? [
      ["Website", p.monitorName], ["Address", p.target], ["Status", "UP"], ["Recovered", when(p.at)], ["Total downtime", duration(p.downtimeSeconds ?? 0)], ["Went down", when(p.startedAt)],
      ["Cause", p.reason], ["Uptime, 24 hours", percent(p.uptime24h)], ["Uptime, 30 days", percent(p.uptime30d)],
    ] : p.kind === "ssl" ? [
      ["Website", p.monitorName], ["Address", p.target], ["Certificate expires", when(p.sslValidTo)], ["Time left", p.sslDaysLeft! < 0 ? "Expired" : `${p.sslDaysLeft} days`],
    ] : [["Sent", when(p.at)]];
  return f.filter((x): x is [string, string] => Boolean(x[1]));
}

const lead = (p: AlertPayload) => ({
  down: `${p.monitorName} stopped responding correctly. We checked more than once before sending this.`,
  recovery: `${p.monitorName} is responding normally again after ${duration(p.downtimeSeconds ?? 0)}.`,
  ssl: `Visitors will see a security warning once this certificate expires. Renew it to keep ${p.monitorName} reachable.`,
  test: "This channel is working. Real alerts will arrive here.",
})[p.kind];

function layout(o: { colour: string; heading: string; lead: string; rows?: [string, string][]; code?: string; buttons?: [string, string][]; foot: string }) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta name="color-scheme" content="dark"><title>${esc(o.heading)}</title></head>
<body style="margin:0;background:#070709;color:#f3f2f8;font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" bgcolor="#070709"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#111115;border:1px solid #26262e;border-radius:14px">
<tr><td style="height:4px;background:${o.colour};border-radius:14px 14px 0 0;font-size:0">&nbsp;</td></tr>
<tr><td style="padding:28px 28px 8px;font-size:15px;font-weight:700;color:#b9a8ff">${BRAND}</td></tr>
<tr><td style="padding:4px 28px 0;font-size:24px;line-height:1.25;font-weight:700">${esc(o.heading)}</td></tr>
<tr><td style="padding:12px 28px 20px;font-size:15px;line-height:1.55;color:#bdbbc9">${esc(o.lead)}</td></tr>
${o.code ? `<tr><td style="padding:0 28px 24px"><div style="background:#1b1b22;border-radius:10px;padding:18px;text-align:center;font-size:30px;font-weight:700;letter-spacing:8px">${esc(o.code)}</div></td></tr>` : ""}
${o.rows?.length ? `<tr><td style="padding:0 28px 20px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">${o.rows.map(([k, v]) =>
    `<tr><td style="padding:10px 12px 10px 0;border-top:1px solid #26262e;font-size:14px;color:#9a98a8;width:38%;vertical-align:top">${esc(k)}</td><td style="padding:10px 0;border-top:1px solid #26262e;font-size:14px;word-break:break-word">${esc(v)}</td></tr>`).join("")}</table></td></tr>` : ""}
${o.buttons?.length ? `<tr><td style="padding:0 28px 28px">${o.buttons.map(([t, u], i) =>
    `<a href="${esc(u)}" style="display:inline-block;margin:0 8px 8px 0;padding:12px 18px;border-radius:9px;font-size:14px;font-weight:600;text-decoration:none;${i ? "color:#d9d6e6;border:1px solid #34343e" : "color:#ffffff;background:#6d4df2"}">${esc(t)}</a>`).join("")}</td></tr>` : ""}
<tr><td style="padding:16px 28px 24px;border-top:1px solid #26262e;font-size:12px;line-height:1.5;color:#85838f">${esc(o.foot)}</td></tr>
</table></td></tr></table></body></html>`;
}

export function alertEmail(p: AlertPayload, tz?: string) {
  const l = links(p), rows = facts(p, tz);
  const heading = { down: `${p.monitorName} is down`, recovery: `${p.monitorName} is back online`, ssl: subject(p), test: "Test alert received" }[p.kind];
  const buttons: [string, string][] = l.incident ? [["View incident", l.incident], ["Open dashboard", l.monitor]] : [["Open dashboard", l.monitor]];
  const foot = `You get these because alerts are on for this address. Change that under Notifications in ${BRAND}.`;
  return {
    subject: subject(p), html: layout({ colour: COLOURS[p.kind], heading, lead: lead(p), rows, buttons, foot }),
    text: [heading, "", lead(p), "", ...rows.map(([k, v]) => `${k}: ${v}`), "", ...buttons.map(([t, u]) => `${t}: ${u}`), "", foot].join("\n"),
  };
}

export function accountEmail(o: { subject: string; heading: string; lead: string; button?: [string, string]; code?: string }) {
  const foot = "If you didn't ask for this, you can ignore it. Nothing will change.";
  return {
    subject: o.subject, html: layout({ colour: COLOURS.test, heading: o.heading, lead: o.lead, code: o.code, buttons: o.button && [o.button], foot }),
    text: [o.heading, "", o.lead, "", o.code ?? "", o.button ? `${o.button[0]}: ${o.button[1]}` : "", "", foot].join("\n"),
  };
}

/** Plain GSM characters, kept short so most alerts fit one or two segments. */
export function smsText(p: AlertPayload): string {
  const site = host(p.target).slice(0, 60);
  switch (p.kind) {
    case "down": {
      const reason = p.httpStatus ? `HTTP ${p.httpStatus} detected` : (p.reason ?? "No response").split(":")[0].slice(0, 60);
      return `ALERT: Your website ${site} is DOWN. ${reason}. Check your monitoring dashboard for details.`;
    }
    case "recovery": return `RECOVERED: ${site} is back ONLINE. Total downtime: ${duration(p.downtimeSeconds ?? 0)}.`;
    case "ssl": return p.sslDaysLeft! < 0 ? `SSL WARNING: the certificate for ${site} has EXPIRED.` : `SSL WARNING: the certificate for ${site} expires in ${p.sslDaysLeft} day${p.sslDaysLeft === 1 ? "" : "s"}.`;
    case "test": return `${BRAND} test message. SMS alerts are working.`;
  }
}

export const colourInt = (k: AlertPayload["kind"]) => parseInt(COLOURS[k].slice(1), 16);
export { lead };
