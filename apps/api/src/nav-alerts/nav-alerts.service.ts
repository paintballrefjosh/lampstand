import { BadRequestException, Inject, Injectable } from "@nestjs/common";
import { and, eq, inArray, lt } from "drizzle-orm";
import { DB, type Db } from "../db/db.module";
import { navAlertDismissals } from "../db/schema";
import type { AuthenticatedUser } from "../auth/current-user.decorator";
import { NavAlertRegistry } from "./nav-alert-registry";
import type { NavAlertPage, NavAlertView } from "./nav-alerts.types";

const KEEP_DISMISSED_MS = 90 * 86_400_000;

/**
 * What the menu shows one person: for each page they may read (a source's permission), its alerts, with the ones they
 * dismissed marked and left out of the counts. A page with nothing wrong is still answered (zero counts), so a missing
 * key means "not yours".
 */
@Injectable()
export class NavAlertsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly registry: NavAlertRegistry,
  ) {}

  async forUser(user: AuthenticatedUser): Promise<Record<string, NavAlertPage>> {
    const sources = this.registry.list().filter((s) => user.permissions.includes(s.permission));
    const answers = await Promise.all(sources.map(async (s) => ({ source: s, alerts: await this.registry.read(s) })));
    const dismissed = await this.dismissedIds(user.id);
    const out: Record<string, NavAlertPage> = {};
    const seen = new Set<string>();
    for (const { source, alerts } of answers) {
      const page = (out[source.href] ??= { notice: 0, warning: 0, critical: 0, items: [] });
      for (const a of alerts ?? []) {
        seen.add(a.id);
        const isDismissed = a.dismissible && dismissed.has(a.id);
        page.items.push({ ...a, dismissed: isDismissed });
        if (!isDismissed) page[a.severity] += 1;
      }
    }
    // A dismissal ends with its problem, so it shows again if the problem returns. Only sources that answered count as "cleared".
    const answered = answers.filter((a) => a.alerts !== null).map((a) => `${a.source.key}:`);
    const gone = [...dismissed].filter((id) => !seen.has(id) && answered.some((p) => id.startsWith(p)));
    if (gone.length > 0) {
      await this.db.delete(navAlertDismissals).where(and(eq(navAlertDismissals.userId, user.id), inArray(navAlertDismissals.alertId, gone)));
    }
    await this.db
      .delete(navAlertDismissals)
      .where(and(eq(navAlertDismissals.userId, user.id), lt(navAlertDismissals.dismissedAt, new Date(Date.now() - KEEP_DISMISSED_MS))));
    return out;
  }

  /** Dismiss one alert for this person. Only an alert that is raised now, that they may see and that is dismissible. */
  async dismiss(user: AuthenticatedUser, id: string): Promise<{ id: string }> {
    const found = await this.find(user, id);
    if (!found.dismissible) throw new BadRequestException("That alert cannot be dismissed");
    await this.db.insert(navAlertDismissals).values({ userId: user.id, alertId: id }).onConflictDoNothing();
    return { id };
  }

  /** Bring a dismissed alert back. */
  async restore(user: AuthenticatedUser, id: string): Promise<{ id: string }> {
    await this.db.delete(navAlertDismissals).where(and(eq(navAlertDismissals.userId, user.id), eq(navAlertDismissals.alertId, id)));
    return { id };
  }

  private async find(user: AuthenticatedUser, id: string): Promise<NavAlertView> {
    const pages = await this.forUser(user);
    for (const page of Object.values(pages)) {
      const hit = page.items.find((i) => i.id === id);
      if (hit) return hit;
    }
    throw new BadRequestException("That alert is not raised");
  }

  private async dismissedIds(userId: string): Promise<Set<string>> {
    const rows = await this.db.select({ id: navAlertDismissals.alertId }).from(navAlertDismissals).where(eq(navAlertDismissals.userId, userId));
    return new Set(rows.map((r) => r.id));
  }
}
