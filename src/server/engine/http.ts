/** A small HTTP client that connects to a pre-validated IP and times each phase. */
import http from "node:http";
import net from "node:net";
import tls from "node:tls";
import zlib from "node:zlib";
import type { CheckTimings } from "../db/schema";
import { resolvePublic } from "./ssrf";

export type CertInfo = {
  subject: string; issuer: string; altNames?: string; fingerprint: string; protocol?: string;
  validFrom: Date; validTo: Date; trusted: boolean; trustError?: string;
};

export class CheckError extends Error {
  constructor(public code: string, message: string, public cert?: CertInfo) { super(message); }
}

export type HttpOptions = {
  method?: string; headers?: Record<string, string>; body?: string; timeoutMs: number;
  maxRedirects?: number; verifyTls?: boolean; maxBodyBytes?: number;
};
export type HttpResult = {
  status: number; headers: http.IncomingHttpHeaders; body: string; ip: string; totalMs: number;
  timings: CheckTimings; cert?: CertInfo; redirects: string[]; finalUrl: string;
};

const nameOf = (o?: tls.PeerCertificate["subject"]) => {
  const first = (v?: string | string[]) => (Array.isArray(v) ? v[0] : v);
  return first(o?.CN) || first(o?.O) || "Unknown";
};

function readCert(socket: tls.TLSSocket): CertInfo | undefined {
  const c = socket.getPeerCertificate();
  if (!c?.valid_to) return undefined;
  return {
    subject: nameOf(c.subject), issuer: first(c.issuer?.O) || nameOf(c.issuer), altNames: c.subjectaltname,
    fingerprint: c.fingerprint256, protocol: socket.getProtocol() ?? undefined,
    validFrom: new Date(c.valid_from), validTo: new Date(c.valid_to),
    trusted: socket.authorized,
    trustError: socket.authorized ? undefined : String((socket.authorizationError as Error & { code?: string })?.code ?? socket.authorizationError),
  };
}
const first = (v?: string | string[]) => (Array.isArray(v) ? v[0] : v);

const TLS_MESSAGES: Record<string, string> = {
  CERT_HAS_EXPIRED: "SSL certificate has expired",
  CERT_NOT_YET_VALID: "SSL certificate is not valid yet",
  DEPTH_ZERO_SELF_SIGNED_CERT: "SSL certificate is self-signed",
  SELF_SIGNED_CERT_IN_CHAIN: "SSL certificate chain contains a self-signed certificate",
  ERR_TLS_CERT_ALTNAME_INVALID: "SSL certificate doesn't match the hostname",
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: "SSL certificate chain is incomplete",
};

/** Turns low-level errors into a stable code and a sentence people can act on. */
export function describeError(err: unknown): CheckError {
  if (err instanceof CheckError) return err;
  const e = err as NodeJS.ErrnoException;
  switch (e?.code) {
    case "BLOCKED_TARGET": return new CheckError("BLOCKED_TARGET", e.message);
    case "ENOTFOUND": case "ENODATA": case "ESERVFAIL": case "EAI_FAIL": case "ENONAME":
      return new CheckError("DNS_FAILURE", "DNS lookup failed: the hostname could not be resolved");
    case "EAI_AGAIN": case "ETIMEOUT": return new CheckError("DNS_FAILURE", "DNS lookup timed out");
    case "ECONNREFUSED": return new CheckError("CONNECTION_REFUSED", "Connection refused by the server");
    case "ECONNRESET": case "EPIPE": return new CheckError("CONNECTION_RESET", "The server closed the connection unexpectedly");
    case "ETIMEDOUT": return new CheckError("TIMEOUT", "Connection timed out");
    case "EHOSTUNREACH": case "ENETUNREACH": return new CheckError("UNREACHABLE", "The server is unreachable");
  }
  if (e?.code?.startsWith?.("ERR_SSL") || e?.code === "EPROTO") return new CheckError("TLS_ERROR", "SSL/TLS handshake failed");
  return new CheckError("REQUEST_FAILED", e?.message?.slice(0, 200) || "Request failed");
}

function connectTcp(address: string, port: number, signal: AbortSignal): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const s = net.connect({ host: address, port, signal });
    s.once("connect", () => { s.off("error", reject); resolve(s); });
    s.once("error", reject);
  });
}

export async function tcpProbe(host: string, port: number, timeoutMs: number) {
  const started = performance.now();
  return withDeadline(timeoutMs, async (signal) => {
    const { address } = await resolvePublic(host, port);
    const dns = performance.now() - started;
    const s = await connectTcp(address, port, signal);
    s.on("error", () => {});
    s.destroy();
    const total = performance.now() - started;
    return { ip: address, totalMs: Math.round(total), timings: { dns: Math.round(dns), connect: Math.round(total - dns) } };
  });
}

/** One deadline covers everything: DNS, connect, TLS, redirects and download. */
export async function withDeadline<T>(ms: number, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const ac = new AbortController();
  let timer!: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new CheckError("TIMEOUT", `No complete response within ${ms >= 1000 ? `${+(ms / 1000).toFixed(1)} s` : `${ms} ms`}`));
      ac.abort();
    }, ms);
  });
  try { return await Promise.race([fn(ac.signal), timeout]); } finally { clearTimeout(timer); ac.abort(); }
}

async function singleRequest(url: URL, o: HttpOptions, signal: AbortSignal) {
  const secure = url.protocol === "https:";
  const port = Number(url.port) || (secure ? 443 : 80);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const timings: CheckTimings = {};
  let mark = performance.now();
  const lap = () => { const now = performance.now(), d = Math.round(now - mark); mark = now; return d; };

  const { address } = await resolvePublic(host, port);
  timings.dns = lap();
  let socket: net.Socket = await connectTcp(address, port, signal);
  signal.addEventListener("abort", () => socket.destroy(), { once: true });
  timings.connect = lap();

  let cert: CertInfo | undefined;
  if (secure) {
    // Validation is checked by hand so an expired certificate's details can still
    // be shown. Nothing is sent to the server until that check has passed.
    const raw = socket;
    const secured = await new Promise<tls.TLSSocket>((resolve, reject) => {
      const t = tls.connect({ socket: raw, host, servername: net.isIP(host) ? undefined : host, rejectUnauthorized: false, ALPNProtocols: ["http/1.1"] });
      t.once("secureConnect", () => resolve(t));
      t.once("error", reject);
      raw.once("close", () => reject(Object.assign(new Error("closed"), { code: "ECONNRESET" })));
    });
    socket = secured;
    timings.tls = lap();
    cert = readCert(secured);
    if (o.verifyTls !== false && !secured.authorized) {
      socket.destroy();
      const code = cert?.trustError ?? "TLS_ERROR";
      throw new CheckError(code === "CERT_HAS_EXPIRED" ? "SSL_EXPIRED" : "SSL_INVALID", TLS_MESSAGES[code] ?? `SSL certificate is not trusted (${code})`, cert);
    }
  }

  const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
    const req = http.request({
      method: o.method ?? "GET", path: url.pathname + url.search, createConnection: () => socket, signal, // no `agent`: with one, Node ignores createConnection and dials the host itself
      headers: {
        "user-agent": "UptimeMonitor/1.0 (+uptime check)", accept: "*/*", "accept-encoding": "gzip, deflate, br",
        ...o.headers,
        ...(o.body ? { "content-length": String(Buffer.byteLength(o.body)) } : {}),
        host: url.host, connection: "close",
      },
    }, resolve);
    req.once("error", reject);
    req.end(o.body);
  });
  timings.firstByte = lap();
  return { res, socket, address, timings, cert, lap };
}

async function readBody(res: http.IncomingMessage, max: number): Promise<string> {
  const enc = res.headers["content-encoding"];
  const un = enc === "gzip" ? zlib.createGunzip() : enc === "deflate" ? zlib.createInflate() : enc === "br" ? zlib.createBrotliDecompress() : null;
  // The cap applies after decompression, so a zip bomb can't exhaust memory.
  const stream = un ? res.pipe(un) : res;
  if (un) res.once("error", (e) => un.destroy(e));
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream as AsyncIterable<Buffer>) {
    chunks.push(chunk);
    if ((size += chunk.length) >= max) break;
  }
  return Buffer.concat(chunks).subarray(0, max).toString("utf8");
}

export async function safeRequest(rawUrl: string, o: HttpOptions): Promise<HttpResult> {
  const started = performance.now();
  return withDeadline(o.timeoutMs, async (signal) => {
    let url = new URL(rawUrl);
    let opts = { ...o };
    const redirects: string[] = [];
    let firstCert: CertInfo | undefined;
    for (;;) {
      if (url.protocol !== "http:" && url.protocol !== "https:") throw new CheckError("BAD_REDIRECT", `Unsupported protocol ${url.protocol}`);
      const r = await singleRequest(url, opts, signal);
      firstCert ??= r.cert;
      const status = r.res.statusCode ?? 0;
      const location = r.res.headers.location;
      if (o.maxRedirects && [301, 302, 303, 307, 308].includes(status) && location) {
        r.res.resume(); r.socket.destroy();
        if (redirects.length >= o.maxRedirects) throw new CheckError("TOO_MANY_REDIRECTS", `More than ${o.maxRedirects} redirects`);
        const next = new URL(location, url); // re-validated by singleRequest on the next pass
        redirects.push(next.href);
        // Custom headers may carry credentials: never forward them to another site.
        if (next.origin !== url.origin) opts = { ...opts, headers: undefined };
        if (status === 303 || ((status === 301 || status === 302) && opts.method === "POST")) opts = { ...opts, method: "GET", body: undefined };
        url = next;
        continue;
      }
      const body = opts.method === "HEAD" ? "" : await readBody(r.res, o.maxBodyBytes ?? 1_048_576);
      r.timings.download = r.lap();
      r.socket.destroy();
      return { status, headers: r.res.headers, body, ip: r.address, totalMs: Math.round(performance.now() - started), timings: r.timings, cert: firstCert, redirects, finalUrl: url.href };
    }
  });
}
