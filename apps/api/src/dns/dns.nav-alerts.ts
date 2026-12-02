import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import { and, desc, gt, isNotNull } from "drizzle-orm";
import { PERMISSIONS } from "@lampstand/shared";
import { DB, type Db } from "../db/db.module";
import { dnsSyncRuns } from "../db/schema";
import { JobStateService } from "../cluster/job-state.service";
import { NavAlertRegistry } from "../nav-alerts/nav-alert-registry";
import type { NavAlert } from "../nav-alerts/nav-alerts.types";

/** A sync run older than this no longer says how DNS stands (the sync runs every few minutes while it is on). */
const RUN_FRESH_MS = 24 * 3_600_000;

/** The DNS entry: the Technitium primary not answering (the health job's state) and the latest sync run. */
@Injectable()
export class DnsNavAlerts implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly registry: NavAlertRegistry,
    private readonly jobState: JobStateService,
  ) {}

  onModuleInit(): void {
    this.registry.register({ key: "dns", href: "/dns", permission: PERMISSIONS.MONITORS_READ_ANY, collect: () => this.collect() });
  }

  async collect(): Promise<NavAlert[]> {
    const out: NavAlert[] = [];
    const state = await this.jobState.get<{ alerted: boolean }>("dns-health", "state").catch(() => null);
    if (state?.value.alerted) {
      out.push({ id: "primary-unreachable", severity: "critical", text: "The Technitium primary is not answering", dismissible: true });
    }
    const [run] = await this.db
      .select()
      .from(dnsSyncRuns)
      .where(and(isNotNull(dnsSyncRuns.finishedAt), gt(dnsSyncRuns.startedAt, new Date(Date.now() - RUN_FRESH_MS))))
      .orderBy(desc(dnsSyncRuns.startedAt))
      .limit(1);
    if (run?.error) {
      out.push({ id: "sync-error", severity: "critical", text: `The last DNS sync failed: ${run.error}`.slice(0, 160), dismissible: true });
    } else if (run && (Number(run.failed) > 0 || Number(run.conflicts) > 0)) {
      out.push({
        id: "sync-hosts",
        severity: "warning",
        text: `The last DNS sync left ${Number(run.failed)} failed and ${Number(run.conflicts)} in conflict`,
        dismissible: true,
      });
    }
    return out;
  }
}
