import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import { and, asc, inArray, or, isNotNull } from "drizzle-orm";
import { PERMISSIONS } from "@lampstand/shared";
import { DB, type Db } from "../db/db.module";
import { tickets } from "../db/schema";
import { NavAlertRegistry } from "../nav-alerts/nav-alert-registry";
import type { NavAlert } from "../nav-alerts/nav-alerts.types";

/** Tickets listed one by one per severity; the rest are folded into one "and N more" line so the menu stays short. */
const LISTED = 8;

/**
 * The Help Desk entry for staff (`tickets:read:any`), from the marks the SLA job leaves on open tickets: one that has missed
 * a first-response or resolution target is critical, one nearing a target is a warning. A ticket that is replied to, resolved
 * or closed no longer counts (the job's marks are cleared on a priority change and reopening, as the pages read them).
 * Waiting and finished tickets are not judged by the job, so they never appear here.
 */
@Injectable()
export class TicketsNavAlerts implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly registry: NavAlertRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.register({ key: "tickets", href: "/tickets", permission: PERMISSIONS.TICKETS_READ_ANY, collect: () => this.collect() });
  }

  async collect(): Promise<NavAlert[]> {
    const rows = await this.db
      .select({
        id: tickets.id,
        number: tickets.number,
        title: tickets.title,
        priority: tickets.priority,
        responseBreachedAt: tickets.responseBreachedAt,
        resolutionBreachedAt: tickets.resolutionBreachedAt,
      })
      .from(tickets)
      .where(
        and(
          inArray(tickets.status, ["open", "in_progress"]),
          or(
            isNotNull(tickets.responseBreachedAt),
            isNotNull(tickets.resolutionBreachedAt),
            isNotNull(tickets.responseWarnedAt),
            isNotNull(tickets.resolutionWarnedAt),
          ),
        ),
      )
      .orderBy(asc(tickets.createdAt));
    const breached = rows.filter((r) => r.responseBreachedAt !== null || r.resolutionBreachedAt !== null);
    const warned = rows.filter((r) => r.responseBreachedAt === null && r.resolutionBreachedAt === null);
    const out: NavAlert[] = [];
    const add = (list: typeof rows, severity: NavAlert["severity"], what: string, more: string) => {
      for (const t of list.slice(0, LISTED)) {
        out.push({ id: t.id, severity, text: `#${t.number} ${t.title}: ${what}`.slice(0, 160), dismissible: true });
      }
      const rest = list.length - LISTED;
      // Not dismissible: its text changes with the count, so a dismissal of it would not mean anything.
      if (rest > 0) out.push({ id: `more-${severity}`, severity, text: `and ${rest} more ticket${rest === 1 ? "" : "s"} ${more}`, dismissible: false });
    };
    add(breached, "critical", "missed its target", "past a target");
    add(warned, "warning", "nearing its target", "nearing a target");
    return out;
  }
}
