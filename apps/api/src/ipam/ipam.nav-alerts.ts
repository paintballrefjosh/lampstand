import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import { isNotNull } from "drizzle-orm";
import { PERMISSIONS } from "@lampstand/shared";
import { DB, type Db } from "../db/db.module";
import { ipamSubnets } from "../db/schema";
import { NavAlertRegistry } from "../nav-alerts/nav-alert-registry";
import type { NavAlert } from "../nav-alerts/nav-alerts.types";

/** The IPAM entry: a subnet whose last sweep failed, one warning each. */
@Injectable()
export class IpamNavAlerts implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly registry: NavAlertRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.register({ key: "ipam", href: "/ipam", permission: PERMISSIONS.MONITORS_READ_ANY, collect: () => this.collect() });
  }

  async collect(): Promise<NavAlert[]> {
    const rows = await this.db
      .select({ id: ipamSubnets.id, cidr: ipamSubnets.cidr, label: ipamSubnets.label, error: ipamSubnets.lastError })
      .from(ipamSubnets)
      .where(isNotNull(ipamSubnets.lastError));
    return rows.map((r) => ({
      id: r.id,
      severity: "warning" as const,
      text: `${r.label || r.cidr}: scan failed: ${r.error ?? ""}`.slice(0, 160),
      dismissible: true,
    }));
  }
}
