import { Inject, Injectable, Logger, type OnModuleInit } from "@nestjs/common";
import { and, eq, inArray, isNull, lt, or, isNotNull } from "drizzle-orm";
import { ClusterJobs } from "../../cluster/cluster-jobs.service";
import { DB, type Db } from "../../db/db.module";
import { groupMemberships, groupModuleAccess, groups, lbApplies, lbClusters, users } from "../../db/schema";
import { NotificationsService } from "../../notifications/notifications.service";
import { maintenanceActive } from "../../monitors/maintenance";
import { SettingsService } from "../../settings/settings.service";
import { deleteInBatches } from "../../retention/batched-delete";
import { LoadBalancerRoutingPlan } from "./routing-plan.service";

const DAY_MS = 24 * 60 * 60_000;
const STALE_RUN_MS = 15 * 60_000;
/** Apply history older than this is removed (docs/load-balancers.md, section 8: apply history gets a retention window). */
export const LB_APPLY_RETENTION_MS = 180 * DAY_MS;
export const LB_DRIFT_KIND = "loadbalancer.drift";

/**
 * Cluster jobs of routing (docs/load-balancers.md, sections 5 and 8). Every job is registered with ClusterJobs, so one node
 * runs it at a time: a run left "running" for over 15 minutes is failed (the API restarted during it), the drift of every
 * cluster is computed daily and a new drift is sent to the load balancer administrators, and apply history is pruned.
 */
@Injectable()
export class LoadBalancerRoutingJobs implements OnModuleInit {
  private readonly logger = new Logger(LoadBalancerRoutingJobs.name);

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly jobs: ClusterJobs,
    private readonly plan: LoadBalancerRoutingPlan,
    private readonly notifications: NotificationsService,
    private readonly settings: SettingsService,
  ) {}

  onModuleInit(): void {
    this.jobs.register({ name: "loadbalancer-applies-recover", everyMs: 5 * 60_000, initialDelayMs: 2 * 60_000, run: async () => void (await this.recoverStaleApplies()) });
    this.jobs.register({ name: "loadbalancer-drift", everyMs: DAY_MS, initialDelayMs: 10 * 60_000, run: () => this.checkDrift() });
    this.jobs.register({ name: "loadbalancer-applies-prune", everyMs: DAY_MS, initialDelayMs: 20 * 60_000, run: async () => void (await this.pruneApplies()) });
  }

  /** Marks applies that have been "running" for over 15 minutes as failed. Returns how many. */
  async recoverStaleApplies(): Promise<number> {
    const cutoff = new Date(Date.now() - STALE_RUN_MS);
    const rows = await this.db
      .update(lbApplies)
      .set({
        status: "failed",
        error: "The apply did not finish: the API restarted or stopped during it. Check each node, then apply again.",
        finishedAt: new Date(),
      })
      .where(and(eq(lbApplies.status, "running"), lt(lbApplies.startedAt, cutoff)))
      .returning({ id: lbApplies.id });
    if (rows.length > 0) this.logger.warn(`${rows.length} load balancer apply run(s) left running were marked failed`);
    return rows.length;
  }

  /**
   * The drift of every cluster (managed objects that differ from the last apply, on any node). The summary is kept on the
   * cluster; a summary that is new, or changed, is sent to the administrators unless maintenance is on.
   */
  async checkDrift(): Promise<void> {
    const clusters = await this.db.select({ id: lbClusters.id, name: lbClusters.name, summary: lbClusters.driftSummary }).from(lbClusters);
    for (const cluster of clusters) {
      try {
        const { output } = await this.plan.buildPlan(cluster.id);
        const summary = output.nodes
          .filter((n) => n.drift.length > 0)
          .map((n) => `${n.name}: ${n.drift.map((d) => d.object).join(", ")}`)
          .join("; ");
        if (summary === cluster.summary) continue;
        await this.db.update(lbClusters).set({ driftSummary: summary }).where(eq(lbClusters.id, cluster.id));
        if (summary === "" || (await maintenanceActive(this.settings))) continue;
        const recipients = await this.administrators();
        if (recipients.length === 0) continue;
        await this.notifications.createMany(
          recipients.map((id) => ({
            recipientUserId: id,
            kind: LB_DRIFT_KIND,
            title: `Load balancer drift in ${cluster.name}`,
            body: `Managed configuration differs from the last apply: ${summary}. Look at the plan before applying again.`,
            link: "/load-balancers",
          })),
        );
      } catch (err) {
        this.logger.warn(`load balancer drift check of ${cluster.name} failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  /** Deletes apply history older than the retention window, in batches. Returns how many rows went. */
  async pruneApplies(): Promise<number> {
    const cutoff = new Date(Date.now() - LB_APPLY_RETENTION_MS);
    return deleteInBatches(async (limit) => {
      const doomed = this.db
        .select({ id: lbApplies.id })
        .from(lbApplies)
        .where(and(lt(lbApplies.startedAt, cutoff), isNotNull(lbApplies.finishedAt)))
        .limit(limit);
      const removed = await this.db
        .delete(lbApplies)
        .where(inArray(lbApplies.id, doomed))
        .returning({ id: lbApplies.id });
      return removed.length;
    });
  }

  /** Members of the admin group and of any group with the load balancer module at admin tier (as the certificate job does). */
  private async administrators(): Promise<string[]> {
    const rows = await this.db
      .selectDistinct({ id: users.id })
      .from(users)
      .innerJoin(groupMemberships, eq(groupMemberships.userId, users.id))
      .innerJoin(groups, eq(groups.id, groupMemberships.groupId))
      .leftJoin(groupModuleAccess, and(eq(groupModuleAccess.groupId, groups.id), eq(groupModuleAccess.moduleKey, "loadbalancers"), eq(groupModuleAccess.tier, "admin")))
      .where(and(eq(users.isActive, true), isNull(users.deletedAt), or(eq(groups.name, "admin"), isNotNull(groupModuleAccess.groupId))));
    return rows.map((r) => r.id);
  }
}
