import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable } from "@nestjs/common";
import { and, desc, eq, sql } from "drizzle-orm";
import {
  UPGRADE_AGENT_LIVE_SEC,
  UPGRADE_MIN_FREE_MB,
  isOpenUpgradeState,
  normalizeRepositoryUrl,
  resolveUpdateRepository,
  UPDATE_KEYS,
  type RollbackUpgradeInput,
  type StartUpgradeInput,
  type UpgradeAgentReport,
  type UpgradeBlocker,
  type UpgradeKind,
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

  private async liveAgent(): Promise<{ report: UpgradeAgentReport | null } | null> {
    const [row] = await this.db
      .select({ report: upgradeAgents.report })
      .from(upgradeAgents)
      .where(and(eq(upgradeAgents.nodeId, this.nodes.identity.nodeId), sql`${upgradeAgents.updatedAt} > now() - (${String(UPGRADE_AGENT_LIVE_SEC)}::text || ' seconds')::interval`));
    return row ? { report: (row.report as UpgradeAgentReport | null) ?? null } : null;
  }

  private async rollout(): Promise<UpgradeRollout | null> {
    const [r] = await this.db.select().from(upgradeRollouts).orderBy(desc(upgradeRollouts.createdAt)).limit(1);
    if (!r) return null;
    const steps = await this.db.select().from(upgradeSteps).where(eq(upgradeSteps.rolloutId, r.id));
    const [who] = r.requestedBy ? await this.db.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, r.requestedBy)) : [];
    return {
      id: r.id,
      kind: r.kind as UpgradeKind,
      state: r.state as UpgradeStepState,
      targetCommit: r.targetCommit,
      requestedBy: who ? (who.name ?? who.email) : null,
      createdAt: r.createdAt.toISOString(),
      finishedAt: r.finishedAt?.toISOString() ?? null,
      steps: steps.map((s) => ({ nodeId: s.nodeId, state: s.state as UpgradeStepState, phase: s.phase, log: s.log })),
    };
  }

  /** Everything that stops a start, each with what to do about it. */
  async blockers(agent: { report: UpgradeAgentReport | null } | null, open: boolean): Promise<UpgradeBlocker[]> {
    if (!agent) {
      return [{ id: "off", reason: "Upgrades from this page are not turned on for this server.", fix: "On the server, add UPGRADE_FROM_UI=yes to .env, then run scripts/compose.sh --prod up -d." }];
    }
    const out: UpgradeBlocker[] = [];
    const report = agent.report;
    if (!report) return [{ id: "starting", reason: "The updater has just started and is still looking at the checkout.", fix: "Wait a minute." }];
    if (report.error) out.push({ id: "error", reason: `The updater could not look for a newer version: ${report.error}`, fix: "Fix that on the server; it looks again within five minutes." });

    const wanted = resolveUpdateRepository(await this.settings.get(UPDATE_KEYS.repository));
    if (normalizeRepositoryUrl(wanted) !== normalizeRepositoryUrl(report.origin)) {
      out.push({
        id: "origin",
        reason: `The update repository setting is ${wanted}, but upgrades come from the server's checkout, which follows ${report.origin}.`,
        fix: `Change the setting back to ${report.origin}, or to switch where upgrades come from, run git remote set-url origin ${wanted} in the checkout on the server.`,
        link: { label: "Open the setting", href: "/admin/settings/site/updates" },
      });
    }
    if (report.dirty) out.push({ id: "dirty", reason: `The checkout on the server has local changes (${report.dirty}).`, fix: "Commit or stash them there: an upgrade runs exactly the version it names." });
    if (report.freeMb !== null && report.freeMb < UPGRADE_MIN_FREE_MB) {
      out.push({ id: "disk", reason: `Only ${report.freeMb} MB is free for Docker; the new images need a few GB.`, fix: "Free some disk space on the server (docker image prune, docker builder prune)." });
    }

    const live = await this.db
      .select({ id: clusterNodes.id })
      .from(clusterNodes)
      .where(and(eq(clusterNodes.role, "full"), sql`${clusterNodes.lastSeen} > now() - (${String(NODE_LIVE_SEC)}::text || ' seconds')::interval`));
    if (live.length > 1) out.push({ id: "cluster", reason: "Upgrading a cluster from this page is not supported yet.", fix: "Run scripts/upgrade-cluster.sh on one of the nodes." });

    const [backup] = await this.db
      .select({ kind: backupOperations.kind })
      .from(backupOperations)
      .where(and(eq(backupOperations.status, "running"), sql`${backupOperations.updatedAt} > now() - ${BACKUP_STALE}::interval`))
      .limit(1);
    if (backup) out.push({ id: "backup", reason: `A ${backup.kind} operation is running.`, fix: "Wait for it to finish (Admin > Backups).", link: { label: "Open Backups", href: "/admin/backups" } });
    const [run] = await this.db.select({ id: infraUpdateRuns.id }).from(infraUpdateRuns).where(eq(infraUpdateRuns.status, "running")).limit(1);
    if (run) out.push({ id: "host-update", reason: "A host update run is in progress, and restarting the app would fail it.", fix: "Wait for it to finish (Monitoring > Infrastructure)." });
    if (open) out.push({ id: "open", reason: "An upgrade is already under way.", fix: "Follow it below." });
    return out;
  }

  async status(user: AuthenticatedUser): Promise<UpgradeStatus> {
    const [agent, rollout] = await Promise.all([this.liveAgent(), this.rollout()]);
    return {
      agent: agent?.report ?? null,
      blockers: await this.blockers(agent, !!rollout && isOpenUpgradeState(rollout.state)),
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

  private async open(user: AuthenticatedUser, kind: UpgradeKind, targetCommit: string | null, previousCommit: string): Promise<UpgradeStatus> {
    try {
      await this.db.transaction(async (tx) => {
        const [rollout] = await tx.insert(upgradeRollouts).values({ kind, targetCommit, previousCommit, requestedBy: user.id }).returning({ id: upgradeRollouts.id });
        await tx.insert(upgradeSteps).values({ rolloutId: rollout!.id, nodeId: this.nodes.identity.nodeId });
      });
    } catch (err) {
      if (dbErrorCode(err) === "23505") throw new ConflictException("An upgrade is already under way.");
      throw err;
    }
    return this.status(user);
  }

  private async ready(): Promise<UpgradeAgentReport> {
    const agent = await this.liveAgent();
    const rollout = await this.rollout();
    const [blocker] = await this.blockers(agent, !!rollout && isOpenUpgradeState(rollout.state));
    if (blocker) throw new ConflictException(`${blocker.reason} ${blocker.fix}`);
    return agent!.report!;
  }

  async start(user: AuthenticatedUser, input: StartUpgradeInput): Promise<UpgradeStatus> {
    const report = await this.ready();
    // Only the commit the updater offers, which the person has just read about.
    if (report.target?.commit !== input.target) throw new BadRequestException("That is no longer the version on offer. Reload the page.");
    if (!report.target.ciChecked && !input.acceptUnchecked) throw new BadRequestException("Confirm that you want a version whose tests could not be checked.");
    await this.confirm(user, input);
    return this.open(user, "upgrade", input.target, report.head);
  }

  async rollback(user: AuthenticatedUser, input: RollbackUpgradeInput): Promise<UpgradeStatus> {
    const report = await this.ready();
    if (!report.rollbackTo) throw new BadRequestException("There is no earlier version recorded to go back to.");
    await this.confirm(user, input);
    return this.open(user, "rollback", report.rollbackTo.commit, report.head);
  }

  /** Only what has not been claimed: a runner is never interrupted. */
  async cancel(user: AuthenticatedUser): Promise<UpgradeStatus> {
    const gone = await this.db
      .update(upgradeSteps)
      .set({ state: "canceled", finishedAt: new Date() })
      .where(eq(upgradeSteps.state, "queued"))
      .returning({ rolloutId: upgradeSteps.rolloutId });
    if (gone.length === 0) throw new ConflictException("Nothing is waiting to start; an upgrade that is running cannot be stopped.");
    await this.db.update(upgradeRollouts).set({ state: "canceled", openMarker: null, finishedAt: new Date() }).where(eq(upgradeRollouts.id, gone[0]!.rolloutId));
    return this.status(user);
  }
}
