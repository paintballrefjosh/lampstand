import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import { desc } from "drizzle-orm";
import { PERMISSIONS } from "@lampstand/shared";
import { DB, type Db } from "../db/db.module";
import { upgradeRollouts } from "../db/schema";
import { NavAlertRegistry } from "../nav-alerts/nav-alert-registry";
import type { NavAlert } from "../nav-alerts/nav-alerts.types";

const WORDS: Record<string, string> = {
  failed: "The last upgrade failed and needs a look",
  interrupted: "The last upgrade was interrupted",
  rolled_back: "The last upgrade did not work and was undone",
};

/** The Admin entry flags the latest upgrade when it did not succeed. */
@Injectable()
export class UpgradeNavAlerts implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly registry: NavAlertRegistry,
  ) {}

  onModuleInit(): void {
    this.registry.register({ key: "upgrade", href: "/admin", permission: PERMISSIONS.SITE_ADMIN, collect: () => this.collect() });
  }

  async collect(): Promise<NavAlert[]> {
    const [last] = await this.db.select().from(upgradeRollouts).orderBy(desc(upgradeRollouts.createdAt)).limit(1);
    const text = last ? WORDS[last.state] : undefined;
    if (!last || !text) return [];
    return [{ id: last.id, severity: last.state === "rolled_back" ? "warning" : "critical", text, dismissible: true }];
  }
}
