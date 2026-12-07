import { Inject, Injectable, Logger, type OnModuleInit } from "@nestjs/common";
import { and, eq, inArray, isNotNull, isNull, lt, sql } from "drizzle-orm";
import { SIGNAGE_KEYS, SIGNAGE_LIMITS, manifestPowerAt, readThumbnailMinutes, screenCheckIssues } from "@lampstand/shared";
import { DB, type Db } from "../db/db.module";
import { signageDevices, signageScreenshots, signageFound, signageMedia, signageSetupRuns, signageStatusSamples } from "../db/schema";
import { ClusterJobs } from "../cluster/cluster-jobs.service";
import { SettingsService } from "../settings/settings.service";
import { NotificationsService } from "../notifications/notifications.service";
import { maintenanceActive } from "../monitors/maintenance";
import { deleteInBatches } from "../retention/batched-delete";
import { getS3 } from "../attachments/s3.client";
import { SignageService } from "./signage.service";
import { SignageCompiler } from "./compiler.service";
import { SignageDevices, mapLimit } from "./devices.service";

const POLL_PARALLEL = 8;
const SAMPLES_KEEP_DAYS = 7;
const RUNS_KEEP_DAYS = 90;
const FOUND_KEEP_DAYS = 30;
const UNUSED_MEDIA_KEEP_DAYS = 30;

/**
 * `signage-poll` (60 s): `signage-ctl status` on every set-up Pi, what it says recorded and sampled.
 * `signage-watch` (60 s): a Pi silent for 5 minutes while its screen should be on is an outage (`signage.device_offline`,
 * urgent, to the Signage admins), CLAIMED through `offline_alerted`; a recovery notice when it answers again. Silenced in
 * maintenance mode. `signage-prune` (hourly): samples 7 days, runs 90, found Pis 30 after last seen, failed media uploads.
 */
@Injectable()
export class SignagePoller implements OnModuleInit {
  private readonly logger = new Logger(SignagePoller.name);
  private polling = false;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly jobs: ClusterJobs,
    private readonly settings: SettingsService,
    private readonly notifications: NotificationsService,
    private readonly content: SignageService,
    private readonly compiler: SignageCompiler,
    private readonly devices: SignageDevices,
  ) {}

  onModuleInit(): void {
    this.jobs.register({ name: "signage-poll", everyMs: 60_000, initialDelayMs: 30_000, schedule: "fixed-delay", run: () => this.poll() });
    this.jobs.register({ name: "signage-watch", everyMs: 60_000, initialDelayMs: 90_000, run: () => this.watch() });
    this.jobs.register({ name: "signage-thumbs", everyMs: 60_000, initialDelayMs: 120_000, schedule: "fixed-delay", run: () => this.thumbnails().then(() => undefined) });
    this.jobs.register({ name: "signage-prune", everyMs: 3_600_000, initialDelayMs: 300_000, run: () => this.prune().then(() => undefined) });
  }

  async poll(): Promise<void> {
    if (this.polling) return;
    this.polling = true;
    try {
      const rows = await this.db.select().from(signageDevices).where(and(eq(signageDevices.status, "active"), eq(signageDevices.enabled, true), eq(signageDevices.hostKeyMismatch, false)));
      await mapLimit(rows, POLL_PARALLEL, async (d) => {
        try {
          const st = await this.devices.ctl(d, "status", [], { timeoutMs: 45_000 });
          await this.devices.recordStatus(d, st);
        } catch (err) {
          this.logger.debug(`signage poll ${d.name}: ${(err as Error).message}`);
        }
      });
    } finally {
      this.polling = false;
    }
  }

  async watch(now: Date = new Date()): Promise<void> {
    const rows = await this.db.select().from(signageDevices).where(and(eq(signageDevices.status, "active"), eq(signageDevices.enabled, true)));
    if (!rows.length) return;
    const quiet = await maintenanceActive(this.settings);
    const manifests = await this.compiler.latestManifests(rows.map((r) => r.screenId).filter((x): x is string => !!x));
    let recipients: string[] | null = null;
    const tell = async (title: string, body: string, id: string, kind = "signage.device_offline") => {
      if (quiet) return;
      recipients ??= await this.content.recipientIds(true);
      await this.notifications.createMany(recipients.map((u) => ({ recipientUserId: u, kind, title, body, link: `/signage/devices/${id}` })));
    };
    for (const d of rows) {
      const silentMs = d.lastSeenAt ? now.getTime() - d.lastSeenAt.getTime() : Infinity;
      const m = d.screenId ? manifests.get(d.screenId) : undefined;
      const power = m ? manifestPowerAt(m, now) : null;
      const offline = silentMs >= SIGNAGE_LIMITS.offlineAfterMin * 60_000 && power !== "off";
      if (offline && !d.offlineAlerted) {
        const [claimed] = await this.db.update(signageDevices).set({ offlineAlerted: true }).where(and(eq(signageDevices.id, d.id), eq(signageDevices.offlineAlerted, false))).returning();
        if (claimed) await tell(`Signage Pi ${d.name} is offline`, d.lastSeenAt ? `It has not answered since ${d.lastSeenAt.toISOString()}${d.lastError ? `: ${d.lastError}` : ""}.` : "It has never answered.", d.id);
      } else if (!offline && d.offlineAlerted && silentMs < SIGNAGE_LIMITS.offlineAfterMin * 60_000) {
        const [claimed] = await this.db.update(signageDevices).set({ offlineAlerted: false }).where(and(eq(signageDevices.id, d.id), eq(signageDevices.offlineAlerted, true))).returning();
        if (claimed) await tell(`Signage Pi ${d.name} is back online`, "It answers again.", d.id);
      }
    }
    await this.watchChecks(rows, tell);
  }

  /**
   * The screen check's notice (kind `signage.screen_check`): one notice when the set of things wrong with a checked screen changes
   * to something new, one when it is all right again. The Pi being offline is the offline watch's notice, so it is left out here
   * and a screen that is offline is not judged (its other readings are old). CLAIMED by a conditional UPDATE of `check_alerted`.
   */
  private async watchChecks(rows: Array<typeof signageDevices.$inferSelect>, tell: (title: string, body: string, id: string, kind?: string) => Promise<void>): Promise<void> {
    const dtos = await this.devices.dtos(rows);
    for (const dto of dtos) {
      const row = rows.find((r) => r.id === dto.id);
      if (!row) continue;
      const issues = screenCheckIssues(dto.problems, dto.checking);
      if (issues.some((p) => p.code === "offline")) continue;
      const signature = issues.length ? issues.map((p) => p.code).sort().join(",") : null;
      const before = row.checkAlerted;
      if (signature === before) continue;
      const known = new Set((before ?? "").split(",").filter(Boolean));
      const hasNew = !!signature && signature.split(",").some((c) => !known.has(c));
      const recovered = !signature && !!before && dto.checking;
      if (signature && !hasNew && !recovered) {
        // Only things went away: remember the smaller set, say nothing.
        await this.claimCheck(row.id, before, signature);
        continue;
      }
      if (!(await this.claimCheck(row.id, before, signature))) continue;
      if (signature) await tell(`Signage screen ${dto.name} is not doing what is scheduled`, issues.map((p) => p.message).join("; "), dto.id, "signage.screen_check");
      else if (recovered) await tell(`Signage screen ${dto.name} is back to normal`, "It matches its schedule again.", dto.id, "signage.screen_check");
    }
  }

  private async claimCheck(id: string, from: string | null, to: string | null): Promise<boolean> {
    const [claimed] = await this.db
      .update(signageDevices)
      .set({ checkAlerted: to })
      .where(and(eq(signageDevices.id, id), from === null ? isNull(signageDevices.checkAlerted) : eq(signageDevices.checkAlerted, from)))
      .returning({ id: signageDevices.id });
    return !!claimed;
  }

  /**
   * `signage-thumbs` (60 s): a picture of each screen for the Screens page. A Pi that answers, whose TV is not switched off by
   * its power times, is asked when its last picture is older than `signage.thumbnail_minutes` (0 = never), at most 6 Pis a tick and
   * 3 at once. A Pi that cannot give one is left until the next tick; nothing is raised for it.
   */
  async thumbnails(now: Date = new Date()): Promise<number> {
    const raw = await this.settings.get(SIGNAGE_KEYS.thumbnailMinutes);
    const every = readThumbnailMinutes(() => raw);
    if (every === 0) return 0;
    const rows = await this.db
      .select()
      .from(signageDevices)
      .where(and(eq(signageDevices.status, "active"), eq(signageDevices.enabled, true), eq(signageDevices.hostKeyMismatch, false), isNotNull(signageDevices.screenId), isNotNull(signageDevices.lastSeenAt)));
    const online = rows.filter((r) => r.lastSeenAt && now.getTime() - r.lastSeenAt.getTime() < SIGNAGE_LIMITS.offlineAfterMin * 60_000 && r.latest?.playerRunning !== false);
    if (!online.length) return 0;
    const [manifests, shots] = await Promise.all([
      this.compiler.latestManifests(online.map((r) => r.screenId).filter((x): x is string => !!x)),
      this.db.select({ id: signageScreenshots.deviceId, at: signageScreenshots.takenAt }).from(signageScreenshots),
    ]);
    const last = new Map(shots.map((s) => [s.id, s.at.getTime()]));
    const due = online
      .filter((d) => {
        const m = d.screenId ? manifests.get(d.screenId) : undefined;
        if (m && manifestPowerAt(m, now) === "off") return false;
        return now.getTime() - (last.get(d.id) ?? 0) >= every * 60_000;
      })
      .sort((a, b) => (last.get(a.id) ?? 0) - (last.get(b.id) ?? 0))
      .slice(0, 6);
    let taken = 0;
    await mapLimit(due, 3, async (d) => {
      try {
        await this.devices.screenshot(d.id);
        taken++;
      } catch (err) {
        this.logger.debug(`signage picture ${d.name}: ${(err as Error).message}`);
      }
    });
    return taken;
  }

  async prune(now: Date = new Date()): Promise<number> {
    const day = 86_400_000;
    let n = 0;
    const samplesCut = new Date(now.getTime() - SAMPLES_KEEP_DAYS * day);
    n += await deleteInBatches(async (limit) => {
      const gone = await this.db
        .delete(signageStatusSamples)
        .where(inArray(signageStatusSamples.id, this.db.select({ id: signageStatusSamples.id }).from(signageStatusSamples).where(lt(signageStatusSamples.ts, samplesCut)).limit(limit)))
        .returning({ id: signageStatusSamples.id });
      return gone.length;
    });
    const runsCut = new Date(now.getTime() - RUNS_KEEP_DAYS * day);
    n += await deleteInBatches(async (limit) => {
      const gone = await this.db
        .delete(signageSetupRuns)
        .where(inArray(signageSetupRuns.id, this.db.select({ id: signageSetupRuns.id }).from(signageSetupRuns).where(and(isNotNull(signageSetupRuns.finishedAt), lt(signageSetupRuns.finishedAt, runsCut))).limit(limit)))
        .returning({ id: signageSetupRuns.id });
      return gone.length;
    });
    const foundCut = new Date(now.getTime() - FOUND_KEEP_DAYS * day);
    n += (await this.db.delete(signageFound).where(lt(signageFound.lastSeenAt, foundCut)).returning({ id: signageFound.id })).length;
    // A failed conversion nobody uses, a month old: its row and any stored file go.
    const mediaCut = new Date(now.getTime() - UNUSED_MEDIA_KEEP_DAYS * day);
    const failed = await this.db
      .select()
      .from(signageMedia)
      .where(and(eq(signageMedia.status, "failed"), lt(signageMedia.updatedAt, mediaCut), sql`NOT EXISTS (SELECT 1 FROM signage_playlist_items i WHERE i.media_id = ${signageMedia.id})`));
    if (failed.length) {
      const { client, bucket } = getS3();
      for (const r of failed) {
        if (r.uploadKey) await client.removeObject(bucket, r.uploadKey).catch(() => undefined);
        await this.db.delete(signageMedia).where(eq(signageMedia.id, r.id));
        n++;
      }
    }
    return n;
  }
}
