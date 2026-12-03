import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import { eq } from "drizzle-orm";
import { PERMISSIONS } from "@lampstand/shared";
import { DB, type Db } from "../db/db.module";
import { printers } from "../db/schema";
import { NavAlertRegistry } from "../nav-alerts/nav-alert-registry";
import type { NavAlert } from "../nav-alerts/nav-alerts.types";

/**
 * The Printers entry, from the last poll (nothing contacts a printer): red is critical, "attention" (yellow) is a warning,
 * and a printer that could not be read (unknown with an error) is a warning. A switched-off printer is left out, and so is one
 * that has never been polled. The text is the printer's own first alert, else its error.
 */
@Injectable()
export class PrintersNavAlerts implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly registry: NavAlertRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.register({ key: "printers", href: "/printers", permission: PERMISSIONS.PRINTERS_READ_ANY, collect: () => this.collect() });
  }

  async collect(): Promise<NavAlert[]> {
    const rows = await this.db
      .select({ id: printers.id, name: printers.name, status: printers.lastStatus, error: printers.lastError, alerts: printers.alerts })
      .from(printers)
      .where(eq(printers.enabled, true));
    const out: NavAlert[] = [];
    for (const p of rows) {
      const first = (Array.isArray(p.alerts) ? (p.alerts as { description?: unknown }[]) : []).find((a) => typeof a.description === "string")?.description as string | undefined;
      if (p.status === "red") {
        out.push({ id: p.id, severity: "critical", text: `${p.name}: ${first ?? p.error ?? "needs attention"}`.slice(0, 160), dismissible: true });
      } else if (p.status === "yellow") {
        out.push({ id: p.id, severity: "warning", text: `${p.name}: ${first ?? "needs attention soon"}`.slice(0, 160), dismissible: true });
      } else if (p.status === "unknown" && p.error) {
        out.push({ id: p.id, severity: "warning", text: `${p.name} could not be read: ${p.error}`.slice(0, 160), dismissible: true });
      }
    }
    return out;
  }
}
