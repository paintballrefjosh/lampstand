import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { and, asc, desc, eq, gte, inArray, sql } from "drizzle-orm";
import {
  LIVESTREAM_PLATFORM_INFO,
  SAVED_SECRET,
  livestreamSetupProblem,
  summariseDestinations,
  type CreateLivestreamInput,
  type Livestream,
  type LivestreamDestination,
  type LivestreamAccess,
  type LivestreamCheck,
  type LivestreamPlatform,
  type LivestreamPlatformTest,
  type LivestreamProblem,
  type LivestreamSample,
  type LivestreamState,
  type UpdateLivestreamInput,
} from "@lampstand/shared";
import { DB, type Db } from "../db/db.module";
import { groups, livestreamChecks, livestreamDestinations, livestreamPictures, livestreams, monitorChecks, monitors } from "../db/schema";
import { encryptSecret } from "../settings/crypto";
import { SettingsService } from "../settings/settings.service";
import { facebookLive, resiEncoders, twitchStream, youtubeDetails } from "./livestream-reader";

export type LivestreamRow = typeof livestreams.$inferSelect;
export type DestinationRow = typeof livestreamDestinations.$inferSelect;

const iso = (d: Date | null) => (d ? d.toISOString() : null);

/**
 * Livestreams: the list and its settings (docs/livestreams.md). A stream holds what is shared (schedule, intervals, who is
 * told) and its destinations, one per platform it goes to; the checking itself is `LivestreamChecker`, per destination. A
 * private link is stored encrypted and never returned (`hasStreamUrl`), like a monitor's secret options.
 */
@Injectable()
export class LivestreamsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly settings: SettingsService,
  ) {}

  destinationDto(r: DestinationRow, enabled: boolean, pictureAt: Date | undefined): LivestreamDestination {
    const hasStreamUrl = !!r.streamUrlEnc;
    const setupProblem = livestreamSetupProblem({ platform: r.platform as LivestreamPlatform, access: r.access as LivestreamAccess, pageUrl: r.pageUrl, hasStreamUrl, platformRef: r.platformRef });
    return {
      id: r.id,
      label: r.label,
      platform: r.platform as LivestreamPlatform,
      access: r.access as LivestreamAccess,
      pageUrl: r.pageUrl,
      hasStreamUrl,
      platformRef: r.platformRef,
      setupProblem,
      state: !enabled ? "disabled" : setupProblem ? "setup" : (r.state as LivestreamState),
      live: r.live,
      liveTitle: r.liveTitle,
      liveStartedAt: iso(r.liveStartedAt),
      viewers: r.viewers,
      source: (r.source as LivestreamDestination["source"]) ?? null,
      platformStatus: r.platformStatus,
      statusCheckedAt: iso(r.statusCheckedAt),
      sampledAt: iso(r.sampledAt),
      nextSampleAt: iso(r.nextSampleAt),
      sample: (r.lastSample as LivestreamSample | null) ?? null,
      sampleProblems: (r.sampleProblems ?? []) as LivestreamProblem[],
      problems: (r.problems ?? []) as LivestreamProblem[],
      problemSince: iso(r.problemSince),
      lastError: r.lastError,
      hasSnapshot: !!pictureAt,
      snapshotAt: iso(pictureAt ?? null),
    };
  }

  /**
   * Streams made before destinations existed (or by a node still on the previous release) have their platform in the
   * stream's own row: each becomes one destination with the stream's id, carrying its readings and picture, so history rows
   * written without a destination still belong to it. Idempotent; returns how many were adopted.
   */
  async adoptLegacy(): Promise<number> {
    const missing = await this.db.execute(sql`SELECT l.id FROM livestreams l WHERE NOT EXISTS (SELECT 1 FROM livestream_destinations d WHERE d.livestream_id = l.id)`);
    const ids = (missing.rows as Array<{ id: string }>).map((r) => r.id);
    for (const id of ids) {
      await this.db.transaction(async (tx) => {
        await tx.execute(sql`
          INSERT INTO livestream_destinations (id, livestream_id, position, platform, access, page_url, stream_url_enc, platform_ref, created_at,
            status_checked_at, sampled_at, next_sample_at, claimed_until, state, live, viewers, live_title, live_started_at, source, platform_status,
            last_error, last_sample, sample_problems, prev_sample_problems, offline_streak, unreachable_streak, problems, problem_since, alerted_problem)
          SELECT id, id, 0, platform, access, page_url, stream_url_enc, platform_ref, created_at,
            status_checked_at, sampled_at, next_sample_at, claimed_until, state, live, viewers, live_title, live_started_at, source, platform_status,
            last_error, last_sample, sample_problems, prev_sample_problems, offline_streak, unreachable_streak, problems, problem_since, alerted_problem
          FROM livestreams WHERE id = ${id}::uuid
          ON CONFLICT (id) DO NOTHING`);
        await tx.execute(sql`
          INSERT INTO livestream_pictures (destination_id, jpeg_b64, taken_at)
          SELECT livestream_id, jpeg_b64, taken_at FROM livestream_snapshots WHERE livestream_id = ${id}::uuid
          ON CONFLICT (destination_id) DO NOTHING`);
      });
    }
    return ids.length;
  }

  async toDto(rows: LivestreamRow[]): Promise<Livestream[]> {
    const groupIds = [...new Set(rows.map((r) => r.alertGroupId).filter((x): x is string => !!x))];
    const monitorIds = [...new Set(rows.map((r) => r.encoderMonitorId).filter((x): x is string => !!x))];
    const groupNames = new Map<string, string>();
    if (groupIds.length) for (const g of await this.db.select({ id: groups.id, name: groups.name }).from(groups).where(inArray(groups.id, groupIds))) groupNames.set(g.id, g.name);
    const encoders = new Map<string, Livestream["encoder"]>();
    if (monitorIds.length) {
      const ms = await this.db.select().from(monitors).where(inArray(monitors.id, monitorIds));
      for (const m of ms) {
        const [last] = await this.db.select({ info: monitorChecks.info }).from(monitorChecks).where(eq(monitorChecks.monitorId, m.id)).orderBy(desc(monitorChecks.ts)).limit(1);
        encoders.set(m.id, { id: m.id, name: m.name, status: m.enabled ? m.status : "disabled", info: last?.info ?? "", checkedAt: iso(m.lastCheckedAt) });
      }
    }
    const ids = rows.map((r) => r.id);
    const dests = ids.length ? await this.db.select().from(livestreamDestinations).where(inArray(livestreamDestinations.livestreamId, ids)).orderBy(asc(livestreamDestinations.position), asc(livestreamDestinations.createdAt)) : [];
    const pictures = new Map<string, Date>();
    if (dests.length) for (const s of await this.db.select({ id: livestreamPictures.destinationId, at: livestreamPictures.takenAt }).from(livestreamPictures).where(inArray(livestreamPictures.destinationId, dests.map((d) => d.id)))) pictures.set(s.id, s.at);
    return rows.map((r) => {
      const mine = dests.filter((d) => d.livestreamId === r.id).map((d) => this.destinationDto(d, r.enabled, pictures.get(d.id)));
      return {
        id: r.id,
        name: r.name,
        statusIntervalSec: r.statusIntervalSec,
        sampleIntervalSec: r.sampleIntervalSec,
        sampleSeconds: r.sampleSeconds,
        schedule: r.schedule,
        graceMin: r.graceMin,
        silenceDb: r.silenceDb,
        checkVideo: r.checkVideo,
        alertGroupId: r.alertGroupId,
        alertGroupName: r.alertGroupId ? (groupNames.get(r.alertGroupId) ?? null) : null,
        encoderMonitorId: r.encoderMonitorId,
        encoder: r.encoderMonitorId ? (encoders.get(r.encoderMonitorId) ?? null) : null,
        enabled: r.enabled,
        destinations: mine,
        ...summariseDestinations(r.enabled, mine),
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      };
    });
  }

  async list(): Promise<Livestream[]> {
    return this.toDto(await this.db.select().from(livestreams).orderBy(asc(livestreams.name)));
  }

  async row(id: string): Promise<LivestreamRow> {
    const [r] = await this.db.select().from(livestreams).where(eq(livestreams.id, id)).limit(1);
    if (!r) throw new NotFoundException("Livestream not found");
    return r;
  }

  async destinations(streamId: string): Promise<DestinationRow[]> {
    return this.db.select().from(livestreamDestinations).where(eq(livestreamDestinations.livestreamId, streamId)).orderBy(asc(livestreamDestinations.position), asc(livestreamDestinations.createdAt));
  }

  async get(id: string): Promise<Livestream> {
    return (await this.toDto([await this.row(id)]))[0]!;
  }

  private async checkLinks(input: { alertGroupId?: string | null; encoderMonitorId?: string | null }): Promise<void> {
    if (input.alertGroupId) {
      const [g] = await this.db.select({ id: groups.id }).from(groups).where(eq(groups.id, input.alertGroupId)).limit(1);
      if (!g) throw new BadRequestException("That group does not exist.");
    }
    if (input.encoderMonitorId) {
      const [m] = await this.db.select({ id: monitors.id }).from(monitors).where(eq(monitors.id, input.encoderMonitorId)).limit(1);
      if (!m) throw new BadRequestException("That monitor does not exist.");
    }
  }

  async create(input: CreateLivestreamInput, userId: string | null): Promise<Livestream> {
    await this.checkLinks(input);
    const { destinations, ...rest } = input;
    const id = await this.db.transaction(async (tx) => {
      const [r] = await tx.insert(livestreams).values({ ...rest, platform: destinations[0]!.platform, createdBy: userId }).returning({ id: livestreams.id });
      await tx.insert(livestreamDestinations).values(
        destinations.map((d, i) => ({
          livestreamId: r!.id,
          position: i,
          label: d.label,
          platform: d.platform,
          access: d.access,
          pageUrl: d.pageUrl,
          platformRef: d.platformRef,
          streamUrlEnc: d.streamUrl && d.streamUrl !== SAVED_SECRET ? encryptSecret(d.streamUrl.trim()) : null,
        })),
      );
      return r!.id;
    });
    return this.get(id);
  }

  /** What a destination's readings are cleared to when what is read, or when, changes: they described something else. */
  private static readonly FRESH = {
    statusCheckedAt: null,
    nextSampleAt: null,
    state: "unknown",
    live: null,
    viewers: null,
    liveTitle: null,
    liveStartedAt: null,
    source: null,
    platformStatus: null,
    lastError: null,
    lastSample: null,
    sampleProblems: null,
    prevSampleProblems: null,
    offlineStreak: 0,
    unreachableStreak: 0,
    problems: null,
    problemSince: null,
  } satisfies Partial<typeof livestreamDestinations.$inferInsert>;

  /**
   * An edit. Anything that changes what is read, or when, starts the readings afresh: the old ones described another stream
   * (or another schedule), and a problem confirmed against them would be wrong. The alert marker is kept, so a problem that
   * is still there is not announced twice, and one that went away is announced as over by the next check. `destinations`,
   * when sent, is the whole list: ones left out are removed (their history with them).
   */
  async update(id: string, input: UpdateLivestreamInput): Promise<Livestream> {
    const before = await this.row(id);
    await this.checkLinks(input);
    const { destinations, ...rest } = input;
    const sharedReads =
      (input.schedule !== undefined && input.schedule !== before.schedule) || (input.enabled !== undefined && input.enabled !== before.enabled);
    await this.db.transaction(async (tx) => {
      await tx.update(livestreams).set({ ...rest, updatedAt: new Date() }).where(eq(livestreams.id, id));
      const existing = await tx.select().from(livestreamDestinations).where(eq(livestreamDestinations.livestreamId, id));
      const cleared: string[] = [];
      if (destinations) {
        const keep = new Set(destinations.map((d) => d.id).filter((x): x is string => !!x));
        for (const d of destinations) if (d.id && !existing.some((e) => e.id === d.id)) throw new BadRequestException("A destination in the list does not belong to this stream.");
        const gone = existing.filter((e) => !keep.has(e.id)).map((e) => e.id);
        if (gone.length) await tx.delete(livestreamDestinations).where(inArray(livestreamDestinations.id, gone));
        for (const [i, d] of destinations.entries()) {
          const link = d.streamUrl === null || d.streamUrl === "" ? { streamUrlEnc: null } : typeof d.streamUrl === "string" && d.streamUrl !== SAVED_SECRET ? { streamUrlEnc: encryptSecret(d.streamUrl.trim()) } : {};
          const values = { position: i, label: d.label, platform: d.platform, access: d.access, pageUrl: d.pageUrl, platformRef: d.platformRef, ...link };
          const old = d.id ? existing.find((e) => e.id === d.id) : undefined;
          if (!old) {
            await tx.insert(livestreamDestinations).values({ livestreamId: id, ...values });
            continue;
          }
          const differs = old.platform !== d.platform || old.access !== d.access || old.pageUrl !== d.pageUrl || old.platformRef !== d.platformRef || "streamUrlEnc" in link;
          await tx.update(livestreamDestinations).set(differs ? { ...values, ...LivestreamsService.FRESH } : values).where(eq(livestreamDestinations.id, old.id));
          if (differs) cleared.push(old.id);
        }
        if (destinations[0]) await tx.update(livestreams).set({ platform: destinations[0].platform }).where(eq(livestreams.id, id));
      }
      if (sharedReads) {
        await tx.update(livestreamDestinations).set(LivestreamsService.FRESH).where(eq(livestreamDestinations.livestreamId, id));
        cleared.push(...existing.map((e) => e.id));
      }
      if (cleared.length) await tx.delete(livestreamPictures).where(inArray(livestreamPictures.destinationId, cleared));
    });
    return this.get(id);
  }

  async remove(id: string): Promise<void> {
    await this.row(id);
    await this.db.delete(livestreams).where(eq(livestreams.id, id));
  }

  /** A destination's still; with none named, the first destination that has one. */
  async snapshot(streamId: string, destinationId?: string): Promise<{ jpeg: Buffer; takenAt: Date } | null> {
    const dests = await this.destinations(streamId);
    const wanted = destinationId ? dests.filter((d) => d.id === destinationId) : dests;
    if (wanted.length === 0) return null;
    const [s] = await this.db.select().from(livestreamPictures).where(inArray(livestreamPictures.destinationId, wanted.map((d) => d.id))).limit(1);
    return s ? { jpeg: Buffer.from(s.jpegB64, "base64"), takenAt: s.takenAt } : null;
  }

  /** Readings of every destination (or one), oldest first. A reading from before destinations existed carries none: it is the first's. */
  async history(id: string, hours: number, destinationId?: string): Promise<LivestreamCheck[]> {
    await this.row(id);
    const since = new Date(Date.now() - hours * 3_600_000);
    const rows = await this.db
      .select()
      .from(livestreamChecks)
      .where(and(eq(livestreamChecks.livestreamId, id), gte(livestreamChecks.ts, since)))
      .orderBy(asc(livestreamChecks.ts))
      .limit(5000);
    return rows
      .map((r) => ({
        ts: r.ts.toISOString(),
        destinationId: r.destinationId ?? id,
        kind: r.kind as LivestreamCheck["kind"],
        live: r.live,
        viewers: r.viewers,
        loudnessLufs: r.loudnessLufs,
        peakDb: r.peakDb,
        problems: (r.problems ?? []) as LivestreamProblem[],
        error: r.error,
      }))
      .filter((r) => !destinationId || r.destinationId === destinationId);
  }

  async choices(): Promise<{ groups: Array<{ id: string; name: string }>; monitors: Array<{ id: string; name: string; kind: string }> }> {
    const gs = await this.db.select({ id: groups.id, name: groups.name }).from(groups).orderBy(asc(groups.name));
    const ms = await this.db.select({ id: monitors.id, name: monitors.name, kind: monitors.kind }).from(monitors).orderBy(asc(monitors.name));
    return { groups: gs, monitors: ms };
  }

  /** The platform keys in the settings, decrypted (empty strings when unset). */
  async platformKeys() {
    const s = async (k: string) => String((await this.settings.get(k)) ?? "").trim();
    return {
      youtubeKey: await s("livestreams.youtube_api_key"),
      twitchId: await s("livestreams.twitch_client_id"),
      twitchSecret: await s("livestreams.twitch_client_secret"),
      facebookToken: await s("livestreams.facebook_page_token"),
      resiId: await s("livestreams.resi_client_id"),
      resiSecret: await s("livestreams.resi_client_secret"),
    };
  }

  /** "Test" on the settings page: one read with the saved keys, said plainly. Resi lists the encoders to choose from. */
  async testPlatform(platform: string): Promise<LivestreamPlatformTest> {
    const k = await this.platformKeys();
    const fail = (message: string): LivestreamPlatformTest => ({ ok: false, message, items: [] });
    try {
      switch (platform) {
        case "resi": {
          if (!k.resiId || !k.resiSecret) return fail("Enter the Resi client ID and secret first.");
          const list = await resiEncoders(k.resiId, k.resiSecret);
          return { ok: true, message: `Resi answered: ${list.length} encoder${list.length === 1 ? "" : "s"}.`, items: list.map((e) => ({ id: e.id, name: e.name, detail: e.detail })) };
        }
        case "youtube": {
          if (!k.youtubeKey) return fail("Enter the YouTube API key first.");
          // A long-finished public video: the call only proves the key works.
          await youtubeDetails(k.youtubeKey, "jNQXAC9IVRw");
          return { ok: true, message: "The YouTube key works.", items: [] };
        }
        case "twitch": {
          if (!k.twitchId || !k.twitchSecret) return fail("Enter the Twitch client ID and secret first.");
          await twitchStream(k.twitchId, k.twitchSecret, "https://www.twitch.tv/twitch");
          return { ok: true, message: "The Twitch client works.", items: [] };
        }
        case "facebook": {
          if (!k.facebookToken) return fail("Enter the page token first.");
          const pageIds = (await this.db.select({ ref: livestreamDestinations.platformRef }).from(livestreamDestinations).where(eq(livestreamDestinations.platform, "facebook"))).map((r) => r.ref).filter(Boolean);
          if (!pageIds[0]) return { ok: true, message: "Saved. Add a Facebook stream with its page ID to try the token.", items: [] };
          await facebookLive(k.facebookToken, pageIds[0]);
          return { ok: true, message: "The page token works.", items: [] };
        }
        default:
          return fail(`${LIVESTREAM_PLATFORM_INFO[platform as LivestreamPlatform]?.label ?? platform} has no API to test.`);
      }
    } catch (err) {
      return fail(`That did not work: ${(err as Error).message}`);
    }
  }
}
