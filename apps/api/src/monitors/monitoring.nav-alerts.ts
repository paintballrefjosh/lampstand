import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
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
    this.registry.register({ key: "monitoring-updates", href: "/monitoring", permission: PERMISSIONS.MONITORS_READ_ANY, collect: () => this.collectUpdates() });
  }

  /**
   * Notices (the blue circle): one per host with software updates waiting (`updates.count` of its last sample), never the number of
   * updates. Only a host that is switched on and answering (up or degraded): a host that is down, disabled or never read says
   * nothing about its updates.
   */
  async collectUpdates(): Promise<NavAlert[]> {
    const rows = await this.db
      .select({ id: infraTargets.id, name: infraTargets.name, count: sql<number>`(${infraTargets.lastSample}->'metrics'->'updates'->>'count')::int`, security: sql<number>`(${infraTargets.lastSample}->'metrics'->'updates'->>'securityCount')::int` })
      .from(infraTargets)
      .where(and(eq(infraTargets.enabled, true), inArray(infraTargets.status, ["up", "degraded"]), sql`(${infraTargets.lastSample}->'metrics'->'updates'->>'count')::int > 0`));
    return rows.map((r) => ({
      id: `${r.id}:updates`,
      severity: "notice" as const,
      text: `${r.name}: software updates waiting${Number(r.security) > 0 ? " (some are security updates)" : ""}`,
      dismissible: true,
    }));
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
