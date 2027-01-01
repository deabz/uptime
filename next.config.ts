import type { NextConfig } from "next";

const dev = process.env.NODE_ENV !== "production";

export default {
  output: "standalone",
  poweredByHeader: false,
  serverExternalPackages: ["@node-rs/argon2", "pg", "pino", "nodemailer", "web-push"],
  headers: async () => [
    { source: "/api/:path*", headers: [{ key: "Content-Security-Policy", value: "default-src 'none'; frame-ancestors 'none'" }] },
    {
      source: "/:path*",
      headers: [
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ...(dev ? [] : [{ key: "Strict-Transport-Security", value: "max-age=31536000" }]),
      ],
    },
  ],
} satisfies NextConfig;
