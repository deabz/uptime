/** Public status page data. Anything returned here is visible to the whole internet. */
import { and, desc, eq, gt, inArray, sql } from "drizzle-orm";
import { db } from "./db";
import { incidents, maintenanceMonitors, maintenanceWindows, monitors, statusPageMonitors, statusPages } from "./db/schema";
import { dailyUptime, uptimeMany } from "./stats";

export async function publicStatus(slug: string) {
  const [page] = await db().select().from(statusPages).where(and(eq(statusPages.slug, slug), eq(statusPages.published, true)));
  if (!page) return null;
  const list = await db().select({ id: monitors.id, name: monitors.name, group: monitors.groupName, status: monitors.status }).from(statusPageMonitors)
    .innerJoin(monitors, eq(monitors.id, statusPageMonitors.monitorId)).where(eq(statusPageMonitors.pageId, page.id)).orderBy(statusPageMonitors.position);
  const ids = list.map((m) => m.id);
  const head = { title: page.title, description: page.description, accent: page.accent, logoUrl: page.logoUrl, websiteUrl: page.websiteUrl };
  if (!ids.length) return { ...head, monitors: [], incidents: [], maintenance: [] };
  const [days, up, inc, maint] = await Promise.all([
    dailyUptime(ids, 90), uptimeMany(ids),
    // The raw failure reason can describe internals, so only the owner's own description is published.
    db().select({ id: incidents.id, name: monitors.name, startedAt: incidents.startedAt, resolvedAt: incidents.resolvedAt, description: incidents.description, resolution: incidents.resolution })
      .from(incidents).innerJoin(monitors, eq(monitors.id, incidents.monitorId)).where(and(inArray(incidents.monitorId, ids), gt(incidents.startedAt, sql`now() - interval '30 days'`))).orderBy(desc(incidents.startedAt)).limit(30),
    db().select({ id: maintenanceWindows.id, title: maintenanceWindows.title, description: maintenanceWindows.description, startsAt: maintenanceWindows.startsAt, endsAt: maintenanceWindows.endsAt, names: sql<string[]>`array_agg(${monitors.name})` })
      .from(maintenanceWindows).innerJoin(maintenanceMonitors, eq(maintenanceMonitors.windowId, maintenanceWindows.id)).innerJoin(monitors, eq(monitors.id, maintenanceMonitors.monitorId))
      .where(and(inArray(maintenanceMonitors.monitorId, ids), gt(maintenanceWindows.endsAt, sql`now()`))).groupBy(maintenanceWindows.id).orderBy(maintenanceWindows.startsAt).limit(20),
  ]);
  return {
    ...head, incidents: inc, maintenance: maint,
    monitors: list.map((m) => ({ ...m, uptime90: up.get(m.id)?.d90 ?? null, days: days.filter((d) => d.id === m.id).map(({ day, up, down, maint }) => ({ day, up, down, maint })) })),
  };
}
