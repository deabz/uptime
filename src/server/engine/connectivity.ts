/** Tells "their site is down" apart from "our connection is down". */
import { env } from "../env";

/** Failures a broken connection on our side would also cause. An HTTP 500 is never one of these. */
export const NETWORK_ERRORS = new Set(["TIMEOUT", "DNS_FAILURE", "UNREACHABLE", "CONNECTION_REFUSED", "CONNECTION_RESET"]);

let last: { at: number; ok: Promise<boolean> } | undefined;
export const resetConnectivityForTests = () => { last = undefined; };

/** True if any well-known site answers. Cached briefly, so many failures at once ask only once. */
export function connectionWorks(): Promise<boolean> {
  const urls = env().CONNECTIVITY_CHECK_URLS.split(",").map((u) => u.trim()).filter(Boolean);
  if (!urls.length) return Promise.resolve(true);
  if (!last || Date.now() - last.at > 10_000)
    last = { at: Date.now(), ok: Promise.any(urls.map((u) => fetch(u, { signal: AbortSignal.timeout(5000), cache: "no-store" }))).then(() => true, () => false) };
  return last.ok;
}
