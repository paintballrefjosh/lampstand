import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable } from "@nestjs/common";
import { and, asc, desc, eq, isNotNull, sql, type AnyColumn } from "drizzle-orm";
import {
  UPGRADE_AGENT_LIVE_SEC,
  UPGRADE_GIVE_UP_SEC,
  isOpenUpgradeState,
  planUpgrade,
  resolveUpdateRepository,
  UPDATE_KEYS,
  type RollbackUpgradeInput,
  type StartUpgradeInput,
  type UpgradeAgentReport,
  type UpgradeKind,
  type UpgradeNode,
  type UpgradePlan,
  type UpgradeRollout,
  type UpgradeStatus,
  type UpgradeStepState,
} from "@lampstand/shared";
import { dbErrorCode } from "@lampstand/shared/db";
import { AuthService } from "../auth/auth.service";
import type { AuthenticatedUser } from "../auth/current-user.decorator";
import { NODE_LIVE_SEC, NodeService } from "../cluster/node.service";
import { DB, type Db } from "../db/db.module";
import { backupOperations, clusterNodes, credentials, infraUpdateRuns, upgradeAgents, upgradeRollouts, upgradeSteps, users } from "../db/schema";
import { SettingsService } from "../settings/settings.service";

/** A backup operation whose row has not moved for this long belongs to a node that died, and blocks nothing. */
const BACKUP_STALE = "10 minutes";
/** An updater heard from within this long, on a node that no longer is, means a node is missing rather than removed. */
const MISSING_NODE_SEC = 86_400;

/**
 * The API's side of upgrades from the web (docs/upgrade-gui.md): what stands in the way, and writing the request the
 * updater claims. It runs nothing itself and has no way to: it has no Docker socket and no checkout.
 */
@Injectable()
export class UpgradeService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly auth: AuthService,
    private readonly nodes: NodeService,
    private readonly settings: SettingsService,
  ) {}

  /** The app nodes, and any node whose updater wrote in the last day (one that has since gone missing). */
  private async upgradeNodes(): Promise<UpgradeNode[]> {
    const fresh = (column: AnyColumn, sec: number) => sql<boolean>`${column} > now() - (${String(sec)}::text || ' seconds')::interval`;
    const app = await this.db.select({ id: clusterNodes.id }).from(clusterNodes).where(and(eq(clusterNodes.role, "full"), fresh(clusterNodes.lastSeen, NODE_LIVE_SEC)));
    const agents = await this.db
      .select({ nodeId: upgradeAgents.nodeId, report: upgradeAgents.report, live: fresh(upgradeAgents.updatedAt, UPGRADE_AGENT_LIVE_SEC) })
      .from(upgradeAgents)
      .where(fresh(upgradeAgents.updatedAt, MISSING_NODE_SEC));
    const live = new Set(app.map((n) => n.id));
    // The node answering this is here, whether or not its heartbeat row is.
    live.add(this.nodes.identity.nodeId);
    return [...new Set([...live, ...agents.map((a) => a.nodeId)])].map((nodeId) => {
      const agent = agents.find((a) => a.nodeId === nodeId);
      const updater = !!agent?.live;
      return { nodeId, live: live.has(nodeId), updater, report: updater ? ((agent!.report as UpgradeAgentReport | null) ?? null) : null };
    });
  }

  private async rollout(): Promise<UpgradeRollout | null> {
    const [r] = await this.db.select().from(upgradeRollouts).orderBy(desc(upgradeRollouts.createdAt)).limit(1);
    if (!r) return null;
    const steps = await this.db.select().from(upgradeSteps).where(eq(upgradeSteps.rolloutId, r.id)).orderBy(asc(upgradeSteps.position));
    const [who] = r.requestedBy ? await this.db.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, r.requestedBy)) : [];
    const quiet = await this.silent();
    return {
      id: r.id,
      kind: r.kind as UpgradeKind,
      state: r.state as UpgradeStepState,
      targetCommit: r.targetCommit,
      requestedBy: who ? (who.name ?? who.email) : null,
      createdAt: r.createdAt.toISOString(),
      finishedAt: r.finishedAt?.toISOString() ?? null,
      steps: steps.map((s) => ({ nodeId: s.nodeId, state: s.state as UpgradeStepState, phase: s.phase, log: s.log, stalled: s.state === "running" && quiet(s.nodeId) })),
    };
  }

  /** Which nodes' updaters have not written for so long that a step of theirs will never be reported. */
  private async silent(): Promise<(nodeId: string) => boolean> {
    const rows = await this.db
      .select({ nodeId: upgradeAgents.nodeId })
      .from(upgradeAgents)
      .where(sql`${upgradeAgents.updatedAt} > now() - (${String(UPGRADE_GIVE_UP_SEC)}::text || ' seconds')::interval`);
    const heard = new Set(rows.map((r) => r.nodeId));
    return (nodeId) => !heard.has(nodeId);
  }

  private async plan(open: boolean): Promise<UpgradePlan> {
    const wanted = resolveUpdateRepository(await this.settings.get(UPDATE_KEYS.repository));
    const plan = planUpgrade(await this.upgradeNodes(), wanted);
    if (plan.blockers[0]?.id === "off" && plan.blockers.length === 1) return plan;

    const [backup] = await this.db
      .select({ kind: backupOperations.kind })
      .from(backupOperations)
      .where(and(eq(backupOperations.status, "running"), sql`${backupOperations.updatedAt} > now() - ${BACKUP_STALE}::interval`))
      .limit(1);
    if (backup) plan.blockers.push({ id: "backup", reason: `A ${backup.kind} operation is running.`, fix: "Wait for it to finish (Admin > Backups).", link: { label: "Open Backups", href: "/admin/backups" } });
    const [run] = await this.db.select({ id: infraUpdateRuns.id }).from(infraUpdateRuns).where(eq(infraUpdateRuns.status, "running")).limit(1);
    if (run) plan.blockers.push({ id: "host-update", reason: "A host update run is in progress, and restarting the app would fail it.", fix: "Wait for it to finish (Monitoring > Infrastructure)." });
    if (open) plan.blockers.push({ id: "open", reason: "An upgrade is already under way.", fix: "Follow it below." });
    return plan;
  }

  async status(user: AuthenticatedUser): Promise<UpgradeStatus> {
    const rollout = await this.rollout();
    const plan = await this.plan(!!rollout && isOpenUpgradeState(rollout.state));
    const off = plan.blockers.some((b) => b.id === "off");
    return {
      plan: off ? null : plan,
      blockers: plan.blockers,
      rollout,
      runningBuild: process.env.BUILD_ID ?? null,
      confirmWith: user.totpEnabled ? "code" : "password",
    };
  }

  /** A fresh password, or two-factor code for someone who has it: a session left open is not enough to start this. */
  private async confirm(user: AuthenticatedUser, input: RollbackUpgradeInput): Promise<void> {
    if (user.totpEnabled) {
      if (input.code && (await this.auth.verifyTotpCode(user.id, input.code))) return;
      throw new ForbiddenException("Enter a current code from your authenticator.");
    }
    const [row] = await this.db.select({ hash: credentials.passwordHash }).from(credentials).where(eq(credentials.userId, user.id));
    if (input.password && (await this.auth.verifyPasswordOrDecoy(row?.hash, input.password))) return;
    throw new ForbiddenException("Enter your password. An account that signs in only with Google or Microsoft needs two-factor turned on first.");
  }

  private async open(user: AuthenticatedUser, kind: UpgradeKind, targetCommit: string, previousCommit: string | null, nodeIds: string[]): Promise<UpgradeStatus> {
    if (nodeIds.length === 0) throw new BadRequestException("No node has anything to do.");
    try {
      await this.db.transaction(async (tx) => {
        const [rollout] = await tx.insert(upgradeRollouts).values({ kind, targetCommit, previousCommit, requestedBy: user.id }).returning({ id: upgradeRollouts.id });
        await tx.insert(upgradeSteps).values(nodeIds.map((nodeId, position) => ({ rolloutId: rollout!.id, nodeId, position })));
      });
    } catch (err) {
      if (dbErrorCode(err) === "23505") throw new ConflictException("An upgrade is already under way.");
      throw err;
    }
    return this.status(user);
  }

  private async ready(): Promise<UpgradePlan> {
    const rollout = await this.rollout();
    const plan = await this.plan(!!rollout && isOpenUpgradeState(rollout.state));
    const [blocker] = plan.blockers;
    if (blocker) throw new ConflictException(`${blocker.reason} ${blocker.fix}`);
    return plan;
  }

  private head(plan: UpgradePlan, nodeId: string | undefined): string | null {
    return plan.nodes.find((n) => n.nodeId === nodeId)?.head ?? null;
  }

  async start(user: AuthenticatedUser, input: StartUpgradeInput): Promise<UpgradeStatus> {
    const plan = await this.ready();
    // Only the commit the updaters offer, which the person has just read about.
    if (plan.target?.commit !== input.target) throw new BadRequestException("That is no longer the version on offer. Reload the page.");
    if (!plan.target.ciChecked && !input.acceptUnchecked) throw new BadRequestException("Confirm that you want a version whose tests could not be checked.");
    await this.confirm(user, input);
    return this.open(user, "upgrade", input.target, this.head(plan, plan.upgrade[0]), plan.upgrade);
  }

  async rollback(user: AuthenticatedUser, input: RollbackUpgradeInput): Promise<UpgradeStatus> {
    const plan = await this.ready();
    if (!plan.rollbackTo) throw new BadRequestException("There is no earlier version recorded to go back to.");
    await this.confirm(user, input);
    return this.open(user, "rollback", plan.rollbackTo.commit, this.head(plan, plan.rollback[0]), plan.rollback);
  }

  /**
   * Stops what has not started: a runner is never interrupted. A step that runs on a node whose updater has gone silent
   * is given up on, or the rollout would stay open for good.
   */
  async cancel(user: AuthenticatedUser): Promise<UpgradeStatus> {
    const [open] = await this.db.select({ id: upgradeRollouts.id }).from(upgradeRollouts).where(isNotNull(upgradeRollouts.openMarker));
    let changed = 0;
    if (open) {
      const inRollout = eq(upgradeSteps.rolloutId, open.id);
      const canceled = await this.db
        .update(upgradeSteps)
        .set({ state: "canceled", finishedAt: new Date() })
        .where(and(inRollout, eq(upgradeSteps.state, "queued")))
        .returning({ id: upgradeSteps.id });
      const quiet = await this.silent();
      const running = await this.db.select({ id: upgradeSteps.id, nodeId: upgradeSteps.nodeId }).from(upgradeSteps).where(and(inRollout, eq(upgradeSteps.state, "running")));
      let stillRunning = 0;
      let givenUp = 0;
      for (const step of running) {
        if (!quiet(step.nodeId)) stillRunning++;
        else {
          await this.db.update(upgradeSteps).set({ state: "interrupted", finishedAt: new Date() }).where(and(eq(upgradeSteps.id, step.id), eq(upgradeSteps.state, "running")));
          givenUp++;
        }
      }
      changed = canceled.length + givenUp;
      // With a node still at work, its updater closes the rollout when that step ends.
      if (changed > 0 && stillRunning === 0) {
        await this.db.update(upgradeRollouts).set({ state: givenUp ? "interrupted" : "canceled", openMarker: null, finishedAt: new Date() }).where(eq(upgradeRollouts.id, open.id));
      }
    }
    if (changed === 0) throw new ConflictException("Nothing is waiting to start; an upgrade that is running cannot be stopped.");
    return this.status(user);
  }
}
