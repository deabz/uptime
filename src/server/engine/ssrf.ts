/**
 * SSRF protection. Every outbound request to a user-supplied address goes
 * through here. The rule is: resolve once, check every address returned, then
 * connect to exactly the address that was checked. Nothing re-resolves the
 * name afterwards, which is what defeats DNS rebinding.
 */
import { lookup as dnsLookup } from "node:dns/promises";
import net from "node:net";
import ipaddr from "ipaddr.js";
import { env } from "../env";

export class BlockedTargetError extends Error {
  code = "BLOCKED_TARGET";
}

export type Resolver = (host: string) => Promise<{ address: string; family: number }[]>;

const systemResolver: Resolver = (host) => dnsLookup(host, { all: true, verbatim: true });
let resolver: Resolver = systemResolver;
export const setResolverForTests = (r?: Resolver) => { resolver = r ?? systemResolver; };

/** Only globally routable unicast addresses pass. Anything unrecognised is refused. */
export function isPublicIp(address: string): boolean {
  if (!ipaddr.isValid(address)) return false;
  const ip = ipaddr.process(address); // unwraps ::ffff:a.b.c.d
  if (ip.range() !== "unicast") return false;
  // IPv6: global unicast is 2000::/3. Tunnelling prefixes that embed IPv4
  // (6to4, Teredo, NAT64) report their own range names and are refused above.
  if (ip.kind() === "ipv6") return ip.match(ipaddr.parseCIDR("2000::/3") as [ipaddr.IPv6, number]);
  return true;
}

const BLOCKED_SUFFIXES = [".localhost", ".local", ".internal", ".intranet", ".lan", ".home", ".corp", ".home.arpa", ".svc"];
// Ports where an HTTP-ish or TCP probe is abusive rather than useful.
const BLOCKED_PORTS = new Set([19, 25]);

const stripBrackets = (h: string) => h.replace(/^\[|\]$/g, "");
const testAllowed = (host: string, port: number) =>
  env().UNSAFE_TEST_ALLOW_HOSTS.split(",").map((s) => s.trim()).filter(Boolean).includes(`${host}:${port}`);

/** Checks that need no network: used for instant form feedback. */
export function assertHostAllowed(rawHost: string, port: number) {
  const host = stripBrackets(rawHost).toLowerCase().replace(/\.$/, "");
  if (testAllowed(host, port)) return;
  if (!host) throw new BlockedTargetError("A hostname is required");
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new BlockedTargetError("Port must be between 1 and 65535");
  if (BLOCKED_PORTS.has(port)) throw new BlockedTargetError(`Port ${port} can't be monitored`);
  if (net.isIP(host)) {
    if (!isPublicIp(host)) throw new BlockedTargetError("Private, local and reserved IP addresses can't be monitored");
  } else if (!host.includes(".") || BLOCKED_SUFFIXES.some((s) => host.endsWith(s))) {
    throw new BlockedTargetError("Local and internal hostnames can't be monitored");
  }
}

export async function resolvePublic(rawHost: string, port: number): Promise<{ address: string; family: number }> {
  const host = stripBrackets(rawHost).toLowerCase();
  assertHostAllowed(host, port);
  const found = net.isIP(host) ? [{ address: host, family: net.isIP(host) }] : await resolver(host);
  if (!found.length) throw Object.assign(new Error(`No address found for ${host}`), { code: "ENOTFOUND" });
  if (!testAllowed(host, port)) {
    // One private answer among public ones is enough to refuse.
    if (!found.every((a) => isPublicIp(a.address)))
      throw new BlockedTargetError(`${host} resolves to a private or reserved address`);
  }
  // Prefer IPv4: many hosting platforms have no outbound IPv6.
  return found.find((a) => a.family === 4) ?? found[0];
}
