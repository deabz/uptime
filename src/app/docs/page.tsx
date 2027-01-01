import type { Metadata } from "next";
import { LinkButton, Logo } from "@/components/ui";
import { env } from "@/server/env";
export const metadata: Metadata = { title: "API docs" };
export const dynamic = "force-dynamic";

const groups: [string, [string, string, string][]][] = [
  ["Monitors", [["GET", "/monitors", "List monitors with status, uptime and recent checks"], ["POST", "/monitors", "Add a monitor"], ["GET", "/monitors/:id", "One monitor, with its certificate, incidents and daily uptime"], ["PATCH", "/monitors/:id", "Change any setting"], ["DELETE", "/monitors/:id", "Delete a monitor and its history"], ["POST", "/monitors/:id/pause", "Pause checks"], ["POST", "/monitors/:id/resume", "Resume checks"], ["POST", "/monitors/:id/check", "Check now"], ["GET", "/monitors/:id/checks", "Individual checks, 50 at a time. ?failed=true, ?before=<id>"], ["GET", "/monitors/:id/series", "Response times. ?range=24h, 7d, 30d, 90d or 1y"], ["GET", "/monitors/:id/export.csv", "Every stored check as CSV"], ["POST", "/monitors/bulk", "pause, resume, delete, group or tag several at once"], ["POST", "/monitors/test", "Try settings without saving"]]],
  ["Incidents", [["GET", "/incidents", "List incidents. ?state=active or resolved"], ["GET", "/incidents/:id", "One incident with its timeline and alerts"], ["PATCH", "/incidents/:id", "Set description or resolution"], ["POST", "/incidents/:id/notes", "Add a note"], ["GET", "/incidents/export.csv", "All incidents as CSV"]]],
  ["Everything else", [["GET", "/overview", "Totals for your account"], ["GET", "/analytics", "Uptime, causes and insights. ?range="], ["GET", "/deliveries", "The alert log"], ["GET, POST", "/maintenance", "List or schedule maintenance"], ["PUT, DELETE", "/maintenance/:id", "Change, or end or cancel, a window"], ["GET, POST", "/status-pages", "List or create status pages"], ["PUT, DELETE", "/status-pages/:id", "Change or delete a status page"]]],
];
const Code = ({ children }: { children: string }) => <pre className="my-4 overflow-x-auto rounded-xl border border-line bg-coal p-4 text-[13px] leading-relaxed"><code>{children}</code></pre>;
const H = ({ children }: { children: string }) => <h2 className="title mt-14 mb-3 text-2xl">{children}</h2>;

export default function Docs() {
  const base = `${env().APP_URL}/api/v1`;
  return (
    <div className="mx-auto max-w-3xl px-5 py-8"><header className="mb-14 flex items-center justify-between"><Logo /><LinkButton size="sm" href="/developers">Get an API key</LinkButton></header>
      <h1 className="display text-4xl sm:text-5xl">API</h1><p className="mt-4 max-w-[62ch] text-dim">JSON over HTTPS. The dashboard uses the same endpoints, so anything you can do there with monitors, you can script.</p>
      <H>Authentication</H><p className="text-dim">Create a key under Developers and send it with each request. Read-only keys can only make GET requests.</p><Code>{`curl ${base}/monitors \\\n  -H "Authorization: Bearer upk_your_key"`}</Code>
      <H>Add a monitor</H><p className="text-dim">Only name and target are required. The rest of these show the defaults you can change.</p><Code>{`curl -X POST ${base}/monitors \\
  -H "Authorization: Bearer upk_your_key" \\
  -H "Content-Type: application/json" \\
  -d '{
    "name": "Checkout API",
    "type": "http",
    "target": "https://api.example.com/health",
    "intervalSeconds": 300,
    "timeoutMs": 10000,
    "failureThreshold": 3,
    "retryIntervalSeconds": 30,
    "expectedStatus": "200-299",
    "jsonAssertions": [{ "path": "status", "op": "eq", "value": "ok" }]
  }'`}</Code><p className="text-dim">For a port, use <code>&quot;type&quot;: &quot;tcp&quot;</code> with a target like <code>db.example.com:5432</code>. For DNS, use <code>&quot;type&quot;: &quot;dns&quot;</code> with <code>dnsRecordType</code> and, if you like, <code>dnsExpected</code>.</p>
      <H>Quiet alerts during a deploy</H><Code>{`START=$(date -u +%Y-%m-%dT%H:%M:%SZ)
END=$(date -u -d "+15 minutes" +%Y-%m-%dT%H:%M:%SZ)
curl -X POST ${base}/maintenance \\
  -H "Authorization: Bearer $UPTIME_KEY" -H "Content-Type: application/json" \\
  -d "{\\"title\\":\\"Deploy\\",\\"startsAt\\":\\"$START\\",\\"endsAt\\":\\"$END\\",\\"monitorIds\\":[\\"$MONITOR_ID\\"]}"`}</Code>
      <H>Endpoints</H>{groups.map(([g, list]) => <section key={g} className="mb-8"><h3 className="mb-2 font-semibold">{g}</h3><ul className="divide-y divide-line border-y border-line text-sm">{list.map(([m, p, d]) => <li key={m + p} className="grid gap-x-4 gap-y-0.5 py-2.5 sm:grid-cols-[6.5rem_14rem_1fr]"><span className="text-faint">{m}</span><code className="break-all">{p}</code><span className="text-dim">{d}</span></li>)}</ul></section>)}
      <H>Errors and limits</H><p className="text-dim">Errors return a matching status code and <code>{`{ "error": "…", "field": "…" }`}</code>. Each key can make 120 requests a minute. After that you get a 429 with a Retry-After header.</p>
      <H>Webhooks</H><p className="text-dim">Events are <code>monitor.down</code>, <code>monitor.recovery</code>, <code>monitor.ssl</code> and <code>monitor.test</code>. Answer with any 2xx. Other answers are retried up to five times, except most 4xx codes, which we treat as final. The same alert keeps the same <code>id</code>, so you can ignore repeats.</p><Code>{`import { createHmac, timingSafeEqual } from "node:crypto";

// rawBody must be the exact bytes received, before JSON parsing.
function verify(rawBody, header, secret) {
  const { t, v1 } = Object.fromEntries(header.split(",").map((p) => p.split("=")));
  if (Math.abs(Date.now() / 1000 - Number(t)) > 300) return false;
  const expected = createHmac("sha256", secret).update(\`\${t}.\${rawBody}\`).digest("hex");
  return v1?.length === expected.length && timingSafeEqual(Buffer.from(v1), Buffer.from(expected));
}

// verify(body, req.headers["x-uptime-signature"], process.env.WEBHOOK_SECRET)`}</Code>
    </div>
  );
}
