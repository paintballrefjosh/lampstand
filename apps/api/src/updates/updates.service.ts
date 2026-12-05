import { Inject, Injectable, Logger, type OnModuleInit } from "@nestjs/common";
import { and, eq, isNull, sql } from "drizzle-orm";
import {
  APP_VERSION,
  DEFAULT_GROUPS,
  DEFAULT_UPDATE_INTERVAL,
  UPDATE_KEYS,
  compareAppVersions,
  parseUpdateRepository,
  resolveUpdateRepository,
  updateIntervalMinutes,
  type UpdateCheck,
  type UpdateStatus,
} from "@lampstand/shared";
import { DB, type Db } from "../db/db.module";
import { clusterNodes, groupMemberships, groups, users } from "../db/schema";
import { ClusterJobs } from "../cluster/cluster-jobs.service";
import { JobStateService } from "../cluster/job-state.service";
import { NODE_LIVE_SEC } from "../cluster/node.service";
import { NotificationsService } from "../notifications/notifications.service";
import { SettingsService } from "../settings/settings.service";
import { changesSince, commitUrlBase, latestVersion, repositoryFetch, type Fetcher } from "./source";

const JOB = "update-check";
/** How often the job looks whether a check is due, so a changed interval applies within a minute. */
const TICK_MS = 60 * 1000;

/**
 * Looks for a newer version on the master branch of the update repository and tells the site admins once per version
 * (.claude/rules/platform.md, "New version notice"). It only reads from it; it never changes the installation.
 */
@Injectable()
export class UpdatesService implements OnModuleInit {
  private readonly logger = new Logger(UpdatesService.name);
  /** A field so tests can answer without the network. */
  fetcher: Fetcher = repositoryFetch;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly jobs: ClusterJobs,
    private readonly jobState: JobStateService,
    private readonly notifications: NotificationsService,
    private readonly settings: SettingsService,
  ) {}

  onModuleInit(): void {
    this.jobs.register({ name: JOB, everyMs: TICK_MS, schedule: "fixed-delay", initialDelayMs: 3 * TICK_MS, run: () => this.run() });
  }

  private async enabled(): Promise<boolean> {
    return (await this.settings.get(UPDATE_KEYS.enabled)) !== false;
  }

  private async repository(): Promise<string> {
    return resolveUpdateRepository(await this.settings.get(UPDATE_KEYS.repository));
  }

  private async interval(): Promise<string> {
    const v = await this.settings.get(UPDATE_KEYS.interval);
    return typeof v === "string" && updateIntervalMinutes(v) !== null ? v.trim() : DEFAULT_UPDATE_INTERVAL;
  }

  async status(): Promise<UpdateStatus> {
    const [enabled, repository, interval, stored] = await Promise.all([
      this.enabled(),
      this.repository(),
      this.interval(),
      this.jobState.get<UpdateCheck>(JOB, "last"),
    ]);
    // A result about another repository says nothing about this one.
    const check = stored && stored.value.repository === repository ? stored.value : null;
    return {
      enabled,
      repository,
      interval,
      runningVersion: APP_VERSION,
      runningBuild: process.env.BUILD_ID ?? null,
      available: !!check?.latestVersion && compareAppVersions(check.latestVersion, APP_VERSION) > 0,
      check,
    };
  }

  /** Asks the repository and stores the answer. A failure is stored too, so the page can say why. */
  async check(): Promise<UpdateStatus> {
    if (!(await this.enabled())) return this.status();
    const repository = await this.repository();
    let result: UpdateCheck;
    try {
      // `resolveUpdateRepository` only returns addresses that parse.
      const repo = parseUpdateRepository(repository)!;
      const { version: latest, kind } = await latestVersion(repo, this.fetcher);
      const changes =
        compareAppVersions(latest, APP_VERSION) > 0
          ? await changesSince(repo, kind, process.env.BUILD_ID ?? null, this.fetcher)
          : { commits: [], totalCommits: 0, approximate: false, baseBuild: null };
      result = { checkedAt: new Date().toISOString(), repository, commitUrlBase: commitUrlBase(repo, kind), latestVersion: latest, ...changes, error: null };
    } catch (err) {
      const message = (err as Error).message;
      this.logger.warn(`update check failed: ${message}`);
      result = { checkedAt: new Date().toISOString(), repository, commitUrlBase: null, latestVersion: null, baseBuild: null, commits: [], totalCommits: 0, approximate: false, error: message };
    }
    await this.jobState.set(JOB, "last", result);
    return this.status();
  }

  /** The newest version any live node runs: during a rolling upgrade the node leading this job may still be on the old one. */
  private async installedVersion(): Promise<string> {
    const rows = await this.db
      .select({ version: clusterNodes.appVersion })
      .from(clusterNodes)
      .where(sql`${clusterNodes.lastSeen} > now() - (${String(NODE_LIVE_SEC)}::text || ' seconds')::interval`);
    return rows.reduce((best, r) => (r.version && compareAppVersions(r.version, best) > 0 ? r.version : best), APP_VERSION);
  }

  /** Whether the interval has passed since the last check of this repository, successful or not. */
  private due(status: UpdateStatus): boolean {
    if (!status.check) return true;
    return Date.now() - Date.parse(status.check.checkedAt) >= updateIntervalMinutes(status.interval)! * 60 * 1000;
  }

  /**
   * The periodic job: check when one is due, and tell the site admins about a version they have not been told about
   * (including one found with Check now).
   */
  async run(): Promise<void> {
    let status = await this.status();
    if (!status.enabled) return;
    if (this.due(status)) status = await this.check();
    const latest = status.check?.latestVersion;
    if (!latest) return;
    const installed = await this.installedVersion();
    if (compareAppVersions(latest, installed) <= 0) return;
    const told = await this.jobState.get<string>(JOB, "notified");
    if (told && compareAppVersions(latest, told.value) <= 0) return;
    const admins = await this.db
      .select({ userId: users.id })
      .from(groupMemberships)
      .innerJoin(groups, eq(groups.id, groupMemberships.groupId))
      .innerJoin(users, eq(users.id, groupMemberships.userId))
      .where(and(eq(groups.name, DEFAULT_GROUPS.ADMIN), eq(users.isActive, true), isNull(users.deletedAt)));
    if (admins.length === 0) return;
    // Recorded before sending: a failure loses one notice (the Updates page still shows it) rather than repeating it.
    await this.jobState.set(JOB, "notified", latest);
    await this.notifications.createMany(
      admins.map((a) => ({
        recipientUserId: a.userId,
        kind: "system.update_available",
        title: `Version ${latest} is available`,
        body: `This installation runs ${installed}. See what changed before you upgrade.`,
        link: "/admin/updates",
      })),
    );
  }
}
