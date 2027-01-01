import { NextResponse, type NextRequest } from "next/server";

/** A fresh nonce per page: only scripts this server wrote can run, so injected ones can't. */
export function proxy(req: NextRequest) {
  const dev = process.env.NODE_ENV !== "production";
  const nonce = btoa(crypto.randomUUID());
  const csp = [
    "default-src 'self'", `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'", // animation libraries set inline styles
    "img-src 'self' data: https:", "font-src 'self' data:", `connect-src 'self'${dev ? " ws:" : ""}`, "worker-src 'self'", "manifest-src 'self'",
    "frame-ancestors 'none'", "base-uri 'self'", "form-action 'self'", "object-src 'none'",
  ].join("; ");
  const headers = new Headers(req.headers);
  headers.set("x-nonce", nonce);
  headers.set("Content-Security-Policy", csp); // Next reads the nonce from here
  const res = NextResponse.next({ request: { headers } });
  res.headers.set("Content-Security-Policy", csp);
  return res;
}
export const config = { matcher: ["/((?!api/|_next/|icon.svg|avatar.png|sw.js|manifest.webmanifest|apple-icon.png|app-icon).*)"] };
