import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import { and, eq } from "drizzle-orm";
import { PERMISSIONS } from "@lampstand/shared";
import { DB, type Db } from "../db/db.module";
import { signageDevices } from "../db/schema";
import { NavAlertRegistry } from "../nav-alerts/nav-alert-registry";
import type { NavAlert } from "../nav-alerts/nav-alerts.types";

/**
 * The Signage entry, from what the `signage-watch` job already decided (nothing contacts a Pi): a Pi it flagged offline
 * (silent past the limit while its screen should be on, `offline_alerted`) is critical, and so is one whose SSH host key
 * changed. Both are dismissible; a Pi that is switched off or not yet set up is left out.
 */
@Injectable()
export class SignageNavAlerts implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly registry: NavAlertRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.register({ key: "signage", href: "/signage", permission: PERMISSIONS.SIGNAGE_READ_ANY, collect: () => this.collect() });
  }

  async collect(): Promise<NavAlert[]> {
    const rows = await this.db
      .select({ id: signageDevices.id, name: signageDevices.name, offline: signageDevices.offlineAlerted, mismatch: signageDevices.hostKeyMismatch, lastSeenAt: signageDevices.lastSeenAt })
      .from(signageDevices)
      .where(and(eq(signageDevices.status, "active"), eq(signageDevices.enabled, true)));
    const out: NavAlert[] = [];
    for (const d of rows) {
      if (d.offline) out.push({ id: `${d.id}:offline`, severity: "critical", text: `${d.name} is offline${d.lastSeenAt ? "" : " (never answered)"}`, dismissible: true });
      if (d.mismatch) out.push({ id: `${d.id}:hostkey`, severity: "critical", text: `${d.name}: its SSH host key changed`, dismissible: true });
    }
    return out;
  }
}
