/** A website that misbehaves on request. Used by the tests; also runnable with `npm run simulator`. */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export type Mode = "ok" | "500" | "503" | "404" | "slow" | "timeout" | "reset";

export async function startSimulator(port = 0) {
  let mode: Mode = "ok";
  const seen: { path: string; headers: http.IncomingHttpHeaders }[] = [];
  const handler: http.RequestListener = (req, res) => {
    const url = new URL(req.url!, "http://x");
    seen.push({ path: url.pathname, headers: req.headers });
    const send = (status: number, body: string, headers = {}) => { res.writeHead(status, { "content-type": "text/html", ...headers }); res.end(body); };
    const act = (m: string) => {
      switch (m) {
        case "500": case "503": case "404": return send(Number(m), `HTTP ${m}`);
        case "slow": return void setTimeout(() => send(200, "slow but fine"), Number(url.searchParams.get("ms") ?? 400));
        case "timeout": return; // accept the connection and never answer
        case "reset": return void req.socket.destroy();
        default: return send(200, "<h1>Welcome</h1> All systems normal");
      }
    };
    if (url.pathname === "/control") { mode = (url.searchParams.get("mode") ?? "ok") as Mode; return send(200, mode); }
    if (url.pathname === "/site") return act(mode); // follows /control
    if (url.pathname === "/redirect") return send(302, "", { location: url.searchParams.get("to") ?? "/ok" });
    if (url.pathname === "/loop") return send(302, "", { location: "/loop" });
    if (url.pathname === "/json") return send(200, JSON.stringify({ status: "healthy", queue: { depth: 7 }, nodes: ["a", "b"] }), { "content-type": "application/json" });
    act(url.pathname.slice(1));
  };
  const server = http.createServer(handler);
  await new Promise<void>((r) => server.listen(port, "127.0.0.1", r));
  const p = (server.address() as AddressInfo).port;
  return {
    port: p, url: `http://127.0.0.1:${p}`, seen, setMode: (m: Mode) => { mode = m; }, handler,
    close: () => { server.closeAllConnections(); return new Promise((r) => server.close(r)); },
  };
}

/** An HTTPS site whose self-made certificate is valid for `days` days. */
export async function startTlsSite(days: number) {
  const dir = mkdtempSync(join(tmpdir(), "uptime-tls-"));
  const key = join(dir, "key.pem"), cert = join(dir, "cert.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", String(days), "-subj", "/O=Test CA/CN=localhost", "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1"], { stdio: "ignore" });
  let requests = 0;
  const server = https.createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (_q, s) => { requests++; s.end("secure"); });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  return { port, url: `https://127.0.0.1:${port}/`, requests: () => requests, close: () => { server.closeAllConnections(); return new Promise((r) => server.close(r)); } };
}

/** Stands in for Resend, Twilio and webhooks: real HTTP requests in, recorded for assertions. */
export async function startProviderStub(port = 0) {
  const calls: { path: string; headers: http.IncomingHttpHeaders; body: string }[] = [];
  let failNext: { status: number; body: string }[] = [];
  const server = http.createServer(async (req, res) => {
    let body = "";
    for await (const c of req) body += c;
    calls.push({ path: req.url!, headers: req.headers, body });
    const f = failNext.shift();
    if (f) { res.writeHead(f.status, { "content-type": "application/json" }); return void res.end(f.body); }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(req.url!.includes("/Messages.json") ? JSON.stringify({ sid: `SM${calls.length}`, status: "queued" }) : JSON.stringify({ id: `em_${calls.length}_${Date.now()}` }));
  });
  await new Promise<void>((r) => server.listen(port, "127.0.0.1", r));
  const p = (server.address() as AddressInfo).port;
  const form = (b: string) => Object.fromEntries(new URLSearchParams(b));
  return {
    port: p, url: `http://127.0.0.1:${p}`, calls, failNext: (...f: { status: number; body: string }[]) => { failNext.push(...f); },
    emails: () => calls.filter((c) => c.path === "/emails").map((c) => JSON.parse(c.body) as { to: string[]; subject: string; html: string; text: string }),
    sms: () => calls.filter((c) => c.path.includes("/Messages.json")).map((c) => form(c.body) as { To: string; Body: string }),
    hooks: () => calls.filter((c) => c.path.startsWith("/hook")),
    reset: () => { calls.length = 0; failNext = []; },
    close: () => { server.closeAllConnections(); return new Promise((r) => server.close(r)); },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const s = await startSimulator(Number(process.env.PORT) || 4010);
  console.log(`Simulator on ${s.url}\n  /ok /500 /503 /404 /slow?ms=400 /timeout /reset /json /redirect /loop\n  /site changes with /control?mode=503 and /control?mode=ok`);
}
