import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { dbErrorReason } from "../db/explain";
import { log } from "../log";
import { version, workerHealth } from "../worker";
import { accountRoutes, authRoutes, keyRoutes } from "./auth";
import { csrf } from "./core";
import { analyticsRoute, channelRoutes, deliveryRoutes, hookRoutes, incidentRoutes, maintenanceRoutes, statusPageRoutes } from "./manage";
import { monitorRoutes, overviewRoute } from "./monitors";

export const api = new Hono().basePath("/api")
  .use(bodyLimit({ maxSize: 100_000, onError: (c) => c.json({ error: "Request is too large" }, 413) }))
  .use(async (c, next) => { await next(); c.header("Cache-Control", "no-store"); })
  .use(csrf)
  /** Point an outside monitor here. 503 means checks or alerts have stopped. */
  .get("/health", async (c) => {
    try { const h = await workerHealth(); return c.json({ ...h, version: version() }, h.ok ? 200 : 503); }
    catch { return c.json({ ok: false, error: "database unavailable" }, 503); }
  })
  /** For the host's own restarts: only asks whether this process is serving. */
  .get("/live", (c) => c.json({ ok: true }))
  .route("/v1/auth", authRoutes)
  .route("/v1/account", accountRoutes)
  .route("/v1/keys", keyRoutes)
  .route("/v1/overview", overviewRoute)
  .route("/v1/monitors", monitorRoutes)
  .route("/v1/incidents", incidentRoutes)
  .route("/v1/channels", channelRoutes)
  .route("/v1/deliveries", deliveryRoutes)
  .route("/v1/maintenance", maintenanceRoutes)
  .route("/v1/status-pages", statusPageRoutes)
  .route("/v1/analytics", analyticsRoute)
  .route("/v1/hooks", hookRoutes);

api.notFound((c) => c.json({ error: "Not found" }, 404));
api.onError((err, c) => {
  if (err instanceof HTTPException) return err.res ?? c.json({ error: err.message }, err.status);
  log.error({ err: dbErrorReason(err), path: c.req.path }, "unhandled API error");
  return c.json({ error: "Something went wrong on our side. Try again." }, 500);
});
