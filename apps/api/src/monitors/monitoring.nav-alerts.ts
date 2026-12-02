import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import { and, isNull, sql } from "drizzle-orm";
import { PERMISSIONS } from "@lampstand/shared";
import { DB, type Db } from "../db/db.module";
import { infraTargets, monitorIncidents, monitors } from "../db/schema";
import { NavAlertRegistry } from "../nav-alerts/nav-alert-registry";
import type { NavAlert } from "../nav-alerts/nav-alerts.types";

/**
 * Open incidents on the Monitoring entry. Critical, except a rule that carries `severity: "warning"` (host thresholds,
 * service checks and groups). Incidents of a disabled monitor or host are left out, as the pages leave them out. Not
 * dismissible: an incident has its own acknowledge, which stops escalation.
 */
@Injectable()
export class MonitoringNavAlerts implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly registry: NavAlertRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.register({ key: "monitoring", href: "/monitoring", permission: PERMISSIONS.MONITORS_READ_ANY, collect: () => this.collect() });
  }

  async collect(): Promise<NavAlert[]> {
    const rows = await this.db
      .select({
        id: monitorIncidents.id,
        detail: monitorIncidents.detail,
        reason: monitorIncidents.reason,
        monitor: monitors.name,
        target: infraTargets.name,
      })
      .from(monitorIncidents)
      .leftJoin(monitors, sql`${monitors.id} = ${monitorIncidents.monitorId}`)
      .leftJoin(infraTargets, sql`${infraTargets.id} = ${monitorIncidents.targetId}`)
      .where(
        and(
          isNull(monitorIncidents.resolvedAt),
          sql`(${monitorIncidents.monitorId} is null or ${monitors.enabled} = true)`,
          sql`(${monitorIncidents.targetId} is null or ${infraTargets.enabled} = true)`,
        ),
      );
    return rows.map((r) => {
      const sev = (r.detail as { severity?: unknown } | null)?.severity;
      const name = r.monitor ?? r.target ?? "Service group";
      return {
        id: r.id,
        severity: sev === "warning" ? "warning" : "critical",
        text: r.reason ? `${name}: ${r.reason}`.slice(0, 160) : `${name} has an open incident`,
        dismissible: false,
      };
    });
  }
}
