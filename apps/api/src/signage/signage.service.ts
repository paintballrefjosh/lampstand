import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException, Optional } from "@nestjs/common";
import { SearchService } from "../search/search.service";
import { and, asc, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import {
  SIGNAGE_KEYS,
  SIGNAGE_RESOLUTIONS,
  SIGNAGE_RESOLUTION_MODES,
  type SignageResolution,
  compilePlaylist,
  legacySignagePriority,
  localDate,
  normaliseSignageSchedule,
  signageMomentText,
  signagePriorityLabel,
  signageRangeProblem,
  signageScheduleConflicts,
  signageScheduleProblem,
  type CompileSchedule,
  type CreateSignagePlaylistInput,
  type CreateSignagePowerScheduleInput,
  type CreateSignageScheduleInput,
  type CreateSignageScreenInput,
  type SignageMediaKind,
  type SignageMediaStatus,
  type SignagePlaylist,
  type SignagePlaylistItemInput,
  type SignagePowerSchedule,
  type SignageSchedule,
  type SignageScheduleItem,
  type SignageScheduleKind,
  type SignageScheduleRule,
  type SignageScreenGroup,
  type SignageScreenGroupInput,
  type SignageTargetType,
  type UpdateSignagePlaylistInput,
  type UpdateSignagePowerScheduleInput,
  type UpdateSignageScheduleInput,
  type UpdateSignageScreenInput,
  signageLiveProblem,
  expandSignagePlaylistItems,
  signageFolderMedia,
  signageFolderPath,
  type SignageAreaType,
  type SignageFolder,
  signagePlaylistUses,
} from "@lampstand/shared";
import { DB, type Db } from "../db/db.module";
import {
  propresenters,
  groupMemberships,
  groupModuleAccess,
  groups,
  locations,
  signageDevices,
  signageFolders,
  signageGroups,
  signageMedia,
  signageOverrides,
  jobState,
  settings,
  signageAccess,
  signagePlaylistFolders,
  signagePlaylistItems,
  signageLiveStates,
  signagePlaylists,
  signagePowerSchedules,
  signageScheduleItems,
  signageSchedules,
  signageScreenGroups,
  signageScreens,
  users,
} from "../db/schema";
import { LocationsService } from "../assets/locations.service";
import { NotificationDeliveryService } from "../notifications/notification-delivery.service";

export type ScreenRow = typeof signageScreens.$inferSelect;

/**
 * Signage content (docs/signage.md): playlists, screens, screen groups, schedules (one-time and repeating) and power schedules. Every write
 * marks the screens to compile (`markDirty`); with fewer than 30 screens it marks them all, which is cheap because a
 * manifest only gets a new version when its content really changed.
 */
@Injectable()
export class SignageService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly locationsService: LocationsService,
    private readonly delivery: NotificationDeliveryService,
    @Optional() private readonly search?: SearchService,
  ) {}

  /** Screens, playlists and media are searchable: refresh this node's index now (the 2-minute reconcile heals the rest). */
  searchChanged(): void {
    this.search?.signageChanged();
  }

  /** Whether power times (the Power page) are in use. Off by default; migration 0116 turns it on where times already exist. */
  async powerTimesOn(): Promise<boolean> {
    const [r] = await this.db.select({ value: settings.value }).from(settings).where(eq(settings.key, SIGNAGE_KEYS.powerTimes)).limit(1);
    return r?.value === true;
  }

  /** The setting changes what every manifest says, so a change since the last look marks every screen to be compiled again. */
  async noticePowerTimesChange(): Promise<void> {
    const on = await this.powerTimesOn();
    const where = and(eq(jobState.job, "signage-compile"), eq(jobState.key, "power-times"));
    const [seen] = await this.db.select({ value: jobState.value }).from(jobState).where(where).limit(1);
    if (seen?.value === on) return;
    await this.markDirty();
    await this.db
      .insert(jobState)
      .values({ job: "signage-compile", key: "power-times", value: on as never })
      .onConflictDoUpdate({ target: [jobState.job, jobState.key], set: { value: on as never, updatedAt: sql`now()` } });
  }

  private async requirePowerTimes(): Promise<void> {
    if (!(await this.powerTimesOn())) throw new BadRequestException("Power times are turned off: switch them on in Signage settings first.");
  }

  /** Mark screens to be compiled by the `signage-compile` job (all of them when no ids are given). */
  async markDirty(screenIds?: string[]): Promise<void> {
    const set = { manifestDirtyAt: new Date() };
    if (screenIds === undefined) await this.db.update(signageScreens).set(set);
    else if (screenIds.length) await this.db.update(signageScreens).set(set).where(inArray(signageScreens.id, screenIds));
  }

  zone(): Promise<string> {
    return this.delivery.zone();
  }

  // ------------------------------------------------------------ playlists

  folders(): Promise<SignageFolder[]> {
    return this.db.select({ id: signageFolders.id, name: signageFolders.name, parentId: signageFolders.parentId }).from(signageFolders);
  }

  playlistFolders(): Promise<SignageFolder[]> {
    return this.db.select({ id: signagePlaylistFolders.id, name: signagePlaylistFolders.name, parentId: signagePlaylistFolders.parentId }).from(signagePlaylistFolders);
  }

  private async checkPlaylistFolder(id: string | null | undefined): Promise<void> {
    if (id && !(await this.playlistFolders()).some((f) => f.id === id)) throw new BadRequestException("That folder no longer exists.");
  }

  /** The thing is gone, so nobody's areas name it any more. */
  async removeAreas(type: SignageAreaType, id: string): Promise<void> {
    await this.db.delete(signageAccess).where(and(eq(signageAccess.targetType, type), eq(signageAccess.targetId, id)));
  }

  private async checkItemTargets(items: SignagePlaylistItemInput[]): Promise<void> {
    const ids = [...new Set(items.map((i) => i.mediaId).filter((x): x is string => !!x))];
    if (ids.length) {
      const found = await this.db.select({ id: signageMedia.id }).from(signageMedia).where(inArray(signageMedia.id, ids));
      if (found.length !== ids.length) throw new BadRequestException("One of the items points at media that no longer exists.");
    }
    const folderIds = [...new Set(items.map((i) => i.folderId).filter((x): x is string => !!x))];
    if (folderIds.length) {
      const found = await this.db.select({ id: signageFolders.id }).from(signageFolders).where(inArray(signageFolders.id, folderIds));
      if (found.length !== folderIds.length) throw new BadRequestException("One of the items points at a folder that no longer exists.");
    }
  }

  async listPlaylists(): Promise<SignagePlaylist[]> {
    const rows = await this.db.select().from(signagePlaylists).orderBy(asc(signagePlaylists.name));
    return this.playlistDtos(rows);
  }

  async getPlaylist(id: string): Promise<SignagePlaylist> {
    const [r] = await this.db.select().from(signagePlaylists).where(eq(signagePlaylists.id, id)).limit(1);
    if (!r) throw new NotFoundException("Playlist not found");
    return (await this.playlistDtos([r]))[0]!;
  }

  private async playlistDtos(rows: Array<typeof signagePlaylists.$inferSelect>): Promise<SignagePlaylist[]> {
    if (!rows.length) return [];
    const [items, folders, library, schedules, screens, tz] = await Promise.all([
      this.db
        .select()
        .from(signagePlaylistItems)
        .where(inArray(signagePlaylistItems.playlistId, rows.map((r) => r.id)))
        .orderBy(asc(signagePlaylistItems.position)),
      this.folders(),
      this.db.select().from(signageMedia),
      this.compileSchedules(),
      this.db.selectDistinct({ playlistId: signageScreens.fallbackPlaylistId }).from(signageScreens),
      this.zone(),
    ]);
    const now = new Date();
    const uses = signagePlaylistUses(schedules, screens.flatMap((s) => s.playlistId ?? []), tz, now);
    const mediaById = new Map(library.map((m) => [m.id, m]));
    const compileMedia = Object.fromEntries(library.map((m) => [m.id, { id: m.id, sha256: m.sha256, kind: m.kind as SignageMediaKind | null, durationS: m.durationS, sizeBytes: m.sizeBytes, status: m.status as SignageMediaStatus, hasAudio: m.hasAudio }]));
    const today = localDate(now, tz);
    return rows.map((r) => {
      const mine = items.filter((x) => x.playlistId === r.id);
      const compiled = compilePlaylist({ id: r.id, name: r.name, defaultImageDurationS: r.defaultImageDurationS, items: expandSignagePlaylistItems(mine, folders, library) }, compileMedia, today);
      const warnings: string[] = [];
      if (compiled.skipped) warnings.push(`${compiled.skipped} item${compiled.skipped === 1 ? " is" : "s are"} not ready (still converting, failed, or the file is missing) and will be skipped.`);
      if (mine.length && !compiled.items.length) warnings.push("Nothing in this playlist plays today: screens fall through to their next rule.");
      return {
        id: r.id,
        name: r.name,
        description: r.description,
        defaultImageDurationS: r.defaultImageDurationS,
        isAdhoc: r.isAdhoc,
        folderId: r.folderId,
        items: mine.map((x) => {
          const inFolder = x.folderId ? signageFolderMedia(x.folderId, folders, library) : [];
          const m = x.mediaId ? mediaById.get(x.mediaId) : undefined;
          const shown = x.folderId ? inFolder.find((f) => f.thumbKey) : m?.thumbKey ? m : undefined;
          return {
            id: x.id,
            mediaId: x.mediaId,
            folderId: x.folderId,
            folderCount: inFolder.length,
            thumbMediaId: shown?.id ?? null,
            thumb: shown ? { id: shown.id, kind: shown.kind as SignageMediaKind | null, width: shown.width, height: shown.height } : null,
            mediaName: x.folderId ? signageFolderPath(x.folderId, folders) : (m?.name ?? "(deleted)"),
            mediaKind: (m?.kind ?? null) as SignageMediaKind | null,
            mediaStatus: (m?.status ?? "ready") as SignageMediaStatus,
            mediaDurationS: m?.durationS ?? null,
            hasThumb: !!shown,
            position: x.position,
            durationS: x.durationS,
            enabled: x.enabled,
            validFrom: x.validFrom,
            validUntil: x.validUntil,
            sound: x.sound,
            mediaHasAudio: !!m?.hasAudio,
          };
        }),
        loopSeconds: Math.round(compiled.items.reduce((sum, i) => sum + i.dur, 0)),
        use: uses.get(r.id) ?? "unused",
        warnings,
        createdAt: r.createdAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      };
    });
  }

  private async writeItems(playlistId: string, items: SignagePlaylistItemInput[]): Promise<void> {
    // One transaction: the page saves on every change, and a compile in between must not see an empty playlist.
    await this.db.transaction(async (tx) => {
      await tx.delete(signagePlaylistItems).where(eq(signagePlaylistItems.playlistId, playlistId));
      if (items.length) {
        await tx.insert(signagePlaylistItems).values(items.map((it, i) => ({ playlistId, mediaId: it.mediaId, folderId: it.folderId, position: i, durationS: it.durationS, enabled: it.enabled, validFrom: it.validFrom, validUntil: it.validUntil, sound: it.sound })));
      }
    });
  }

  async createPlaylist(input: CreateSignagePlaylistInput, userId: string | null): Promise<SignagePlaylist> {
    await this.checkItemTargets(input.items);
    await this.checkPlaylistFolder(input.folderId);
    const [r] = await this.db.insert(signagePlaylists).values({ name: input.name, description: input.description, defaultImageDurationS: input.defaultImageDurationS, isAdhoc: input.isAdhoc, folderId: input.folderId, createdBy: userId }).returning();
    await this.writeItems(r!.id, input.items);
    await this.markDirty();
    this.searchChanged();
    return this.getPlaylist(r!.id);
  }

  async updatePlaylist(id: string, input: UpdateSignagePlaylistInput): Promise<SignagePlaylist> {
    await this.getPlaylist(id);
    const { items, ...rest } = input;
    if (items) await this.checkItemTargets(items);
    await this.checkPlaylistFolder(rest.folderId);
    await this.db.update(signagePlaylists).set({ ...rest, updatedAt: new Date() }).where(eq(signagePlaylists.id, id));
    if (items) await this.writeItems(id, items);
    await this.markDirty();
    this.searchChanged();
    return this.getPlaylist(id);
  }

  async deletePlaylist(id: string): Promise<void> {
    await this.getPlaylist(id);
    // One-time entries that are over do not count (they go with the playlist).
    const [inUse] = await this.db
      .select({ n: sql<number>`count(*)` })
      .from(signageSchedules)
      .where(
        and(
          or(eq(signageSchedules.playlistId, id), inArray(signageSchedules.id, this.db.select({ id: signageScheduleItems.scheduleId }).from(signageScheduleItems).where(eq(signageScheduleItems.playlistId, id)))),
          sql`(${signageSchedules.kind} IS DISTINCT FROM 'once' OR ${signageSchedules.endsAt} > now())`,
        ),
      );
    if (Number(inUse?.n ?? 0) > 0) throw new ConflictException("Schedule entries still use this playlist. Change or delete them first.");
    await this.db.delete(signagePlaylists).where(eq(signagePlaylists.id, id));
    await this.markDirty();
    this.searchChanged();
  }

  // ------------------------------------------------------------ screen groups

  async listGroups(): Promise<SignageScreenGroup[]> {
    const rows = await this.db.select().from(signageGroups).orderBy(asc(signageGroups.name));
    const counts = await this.db.select({ groupId: signageScreenGroups.groupId, n: sql<number>`count(*)` }).from(signageScreenGroups).groupBy(signageScreenGroups.groupId);
    const by = new Map(counts.map((c) => [c.groupId, Number(c.n)]));
    return rows.map((g) => ({ id: g.id, name: g.name, description: g.description, screenCount: by.get(g.id) ?? 0 }));
  }

  async createGroup(input: SignageScreenGroupInput): Promise<SignageScreenGroup> {
    const [g] = await this.db.insert(signageGroups).values(input).returning();
    this.searchChanged();
    return { id: g!.id, name: g!.name, description: g!.description, screenCount: 0 };
  }

  async updateGroup(id: string, input: Partial<SignageScreenGroupInput>): Promise<SignageScreenGroup> {
    const res = await this.db.update(signageGroups).set(input).where(eq(signageGroups.id, id)).returning();
    if (!res.length) throw new NotFoundException("Screen group not found");
    this.searchChanged(); // screens are found by their groups' names
    return (await this.listGroups()).find((g) => g.id === id)!;
  }

  async deleteGroup(id: string): Promise<void> {
    const res = await this.db.delete(signageGroups).where(eq(signageGroups.id, id)).returning({ id: signageGroups.id });
    if (!res.length) throw new NotFoundException("Screen group not found");
    await this.removeTargetFromSchedules("group", id);
    await this.removeAreas("screen_group", id);
    await this.db.delete(signagePowerSchedules).where(and(eq(signagePowerSchedules.targetType, "group"), eq(signagePowerSchedules.targetId, id)));
    await this.markDirty();
    this.searchChanged();
  }

  // ------------------------------------------------------------ screens

  async screenRows(): Promise<ScreenRow[]> {
    return this.db.select().from(signageScreens).orderBy(asc(signageScreens.name));
  }

  async screenRow(id: string): Promise<ScreenRow> {
    const [r] = await this.db.select().from(signageScreens).where(eq(signageScreens.id, id)).limit(1);
    if (!r) throw new NotFoundException("Screen not found");
    return r;
  }

  async groupIdsByScreen(): Promise<Map<string, string[]>> {
    const rows = await this.db.select().from(signageScreenGroups);
    const out = new Map<string, string[]>();
    for (const r of rows) out.set(r.screenId, [...(out.get(r.screenId) ?? []), r.groupId]);
    return out;
  }

  async locationNames(ids: string[]): Promise<Map<string, string>> {
    const uniq = [...new Set(ids)];
    if (!uniq.length) return new Map();
    const rows = await this.db.select({ id: locations.id, name: locations.name }).from(locations).where(inArray(locations.id, uniq));
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  private async checkScreenLinks(input: { locationId?: string | null; fallbackPlaylistId?: string | null; groupIds?: string[] }): Promise<void> {
    await this.locationsService.check(input.locationId ?? null);
    if (input.fallbackPlaylistId) await this.getPlaylist(input.fallbackPlaylistId);
    if (input.groupIds?.length) {
      const found = await this.db.select({ id: signageGroups.id }).from(signageGroups).where(inArray(signageGroups.id, input.groupIds));
      if (found.length !== new Set(input.groupIds).size) throw new BadRequestException("One of the screen groups does not exist.");
    }
  }

  private async setGroups(screenId: string, groupIds: string[]): Promise<void> {
    await this.db.delete(signageScreenGroups).where(eq(signageScreenGroups.screenId, screenId));
    const uniq = [...new Set(groupIds)];
    if (uniq.length) await this.db.insert(signageScreenGroups).values(uniq.map((groupId) => ({ screenId, groupId })));
  }

  async createScreen(input: CreateSignageScreenInput): Promise<ScreenRow> {
    await this.checkScreenLinks(input);
    this.checkLive({ tvControl: input.tvControl, hdmiInput: input.hdmiInput, liveInput: input.liveInput ?? null, liveTimerUuid: input.liveTimerUuid ?? null });
    const { groupIds, resolution, ...rest } = input;
    const liveProPresenterId = await this.timerSource(input.liveTimerUuid ?? null, input.liveProPresenterId ?? null, true);
    const [r] = await this.db.insert(signageScreens).values({ ...rest, liveProPresenterId, ...resolutionColumns(resolution), manifestDirtyAt: new Date() }).returning();
    await this.setGroups(r!.id, groupIds);
    this.searchChanged();
    return r!;
  }

  async updateScreen(id: string, input: UpdateSignageScreenInput): Promise<ScreenRow> {
    const before = await this.screenRow(id);
    await this.checkScreenLinks(input);
    const merged = {
      tvControl: input.tvControl ?? before.tvControl,
      hdmiInput: input.hdmiInput === undefined ? before.hdmiInput : input.hdmiInput,
      liveInput: input.liveInput === undefined ? before.liveInput : input.liveInput,
      liveTimerUuid: input.liveTimerUuid === undefined ? before.liveTimerUuid : input.liveTimerUuid,
    };
    this.checkLive(merged);
    const { groupIds, resolution, ...rest } = input;
    const liveProPresenterId = await this.timerSource(
      merged.liveTimerUuid,
      input.liveProPresenterId === undefined ? before.liveProPresenterId : input.liveProPresenterId,
      merged.liveTimerUuid !== before.liveTimerUuid || input.liveProPresenterId !== undefined,
    );
    // A different feed or timer starts afresh: what was seen of the old one says nothing about it.
    if (merged.liveInput !== before.liveInput || merged.liveTimerUuid !== before.liveTimerUuid || liveProPresenterId !== before.liveProPresenterId) {
      await this.db.delete(signageLiveStates).where(eq(signageLiveStates.screenId, id));
    }
    await this.db.update(signageScreens).set({ ...rest, liveProPresenterId, ...(resolution ? resolutionColumns(resolution) : {}), updatedAt: new Date(), manifestDirtyAt: new Date() }).where(eq(signageScreens.id, id));
    if (groupIds) await this.setGroups(id, groupIds);
    this.searchChanged();
    return this.screenRow(id);
  }

  /** The ProPresenter a screen's timer is on. Left out, it is the only one; with several it has to be said (`changed` = the timer was chosen now). */
  private async timerSource(timer: string | null, id: string | null, changed: boolean): Promise<string | null> {
    if (!timer) return null;
    if (!changed) return id;
    const rows = await this.db.select({ id: propresenters.id }).from(propresenters);
    if (id) {
      if (!rows.some((r) => r.id === id)) throw new BadRequestException("That ProPresenter is no longer set up.");
      return id;
    }
    if (rows.length > 1) throw new BadRequestException("Say which ProPresenter the timer is on.");
    return rows[0]?.id ?? null;
  }

  private checkLive(s: Parameters<typeof signageLiveProblem>[0]): void {
    const problem = signageLiveProblem(s);
    if (problem) throw new BadRequestException(problem);
  }

  async deleteScreen(id: string): Promise<void> {
    await this.screenRow(id);
    await this.db.delete(signageScreens).where(eq(signageScreens.id, id));
    await this.removeTargetFromSchedules("screen", id);
    await this.removeAreas("screen", id);
    await this.db.delete(signagePowerSchedules).where(and(eq(signagePowerSchedules.targetType, "screen"), eq(signagePowerSchedules.targetId, id)));
    this.searchChanged();
  }

  /** Names for targets (screens and screen groups) in one read. */
  async targetNames(): Promise<Map<string, string>> {
    const [s, g] = await Promise.all([this.db.select({ id: signageScreens.id, name: signageScreens.name }).from(signageScreens), this.db.select({ id: signageGroups.id, name: signageGroups.name }).from(signageGroups)]);
    return new Map([...s, ...g].map((r) => [r.id, r.name]));
  }

  private async checkTarget(targetType: SignageTargetType, targetId: string | null): Promise<void> {
    if (targetType === "all") return;
    if (!targetId) throw new BadRequestException("Pick a screen or a screen group.");
    const table = targetType === "screen" ? signageScreens : signageGroups;
    const [r] = await this.db.select({ id: table.id }).from(table).where(eq(table.id, targetId)).limit(1);
    if (!r) throw new BadRequestException(targetType === "screen" ? "That screen does not exist." : "That screen group does not exist.");
  }

  private async playlistNames(): Promise<Map<string, string>> {
    const rows = await this.db.select({ id: signagePlaylists.id, name: signagePlaylists.name }).from(signagePlaylists);
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  // ------------------------------------------------------------ schedules (one-time and repeating entries)

  /**
   * A screen or group is gone: its items go from every entry, and an entry left with none goes too (as before, when an entry had
   * one target). An entry that keeps items has its own columns set to the first of them again.
   */
  private async removeTargetFromSchedules(type: "screen" | "group", id: string): Promise<void> {
    const hit = (t: typeof signageSchedules | typeof signageScheduleItems) => and(eq(t.targetType, type), eq(t.targetId, id));
    const touched = await this.db.select({ id: signageScheduleItems.scheduleId }).from(signageScheduleItems).where(hit(signageScheduleItems));
    await this.db.delete(signageScheduleItems).where(hit(signageScheduleItems));
    for (const { id: scheduleId } of touched) {
      const left = await this.db.select().from(signageScheduleItems).where(eq(signageScheduleItems.scheduleId, scheduleId)).orderBy(asc(signageScheduleItems.position));
      if (!left.length) {
        await this.db.delete(signageSchedules).where(eq(signageSchedules.id, scheduleId));
        continue;
      }
      const f = left[0]!;
      await this.db.update(signageSchedules).set({ targetType: f.targetType, targetId: f.targetId, playlistId: f.playlistId }).where(eq(signageSchedules.id, scheduleId));
    }
    // Entries without item rows (written by the previous release) still carry the one target in their own columns.
    await this.db.delete(signageSchedules).where(and(hit(signageSchedules), sql`NOT EXISTS (SELECT 1 FROM signage_schedule_items i WHERE i.schedule_id = ${signageSchedules.id})`));
  }

  /** Every entry's item rows, in order, by entry. */
  private async scheduleItemRows(): Promise<Map<string, ScheduleItemRow[]>> {
    const rows = await this.db.select().from(signageScheduleItems).orderBy(asc(signageScheduleItems.position));
    const by = new Map<string, ScheduleItemRow[]>();
    for (const r of rows) by.set(r.scheduleId, [...(by.get(r.scheduleId) ?? []), r]);
    return by;
  }

  /** Every entry as the compiler and the conflict check read it: one `CompileSchedule` per item, all with the entry's id. */
  async compileSchedules(): Promise<CompileSchedule[]> {
    const [rows, items] = await Promise.all([this.db.select().from(signageSchedules), this.scheduleItemRows()]);
    return rows.flatMap((row) => expandScheduleRow(row, items.get(row.id)));
  }

  async listSchedules(): Promise<SignageSchedule[]> {
    const [rows, itemRows, names, pls, tz] = await Promise.all([
      this.db.select().from(signageSchedules).orderBy(asc(signageSchedules.name)),
      this.scheduleItemRows(),
      this.targetNames(),
      this.playlistNames(),
      this.zone(),
    ]);
    const now = Date.now();
    const today = localDate(now, tz);
    return rows.map((row) => {
      const r = scheduleRowToCompile(row);
      const items = scheduleItemsOfRow(row, itemRows.get(row.id)).map((it) => ({
        ...it,
        targetName: it.targetType === "all" ? "All screens" : (names.get(it.targetId ?? "") ?? "(deleted)"),
        playlistName: pls.get(it.playlistId) ?? "(deleted)",
      }));
      const first = items[0]!;
      const state: SignageSchedule["state"] =
        r.kind === "once"
          ? r.endsAt && r.endsAt.getTime() <= now
            ? "ended"
            : r.startsAt && r.startsAt.getTime() <= now
              ? "active"
              : "upcoming"
          : r.endDate && r.endDate < today
            ? "ended"
            : null;
      return {
        id: r.id,
        name: r.name,
        kind: r.kind,
        items,
        targetType: first.targetType,
        targetId: first.targetId,
        targetName: first.targetName,
        playlistId: first.playlistId,
        playlistName: first.playlistName,
        priority: r.priority,
        startsAt: r.startsAt?.toISOString() ?? null,
        endsAt: r.endsAt?.toISOString() ?? null,
        daysOfWeek: r.daysOfWeek,
        monthWeeks: r.monthWeeks,
        startTime: r.startTime,
        endTime: r.endTime,
        startDate: r.startDate,
        endDate: r.endDate,
        forcePowerOn: r.forcePowerOn,
        offAtEnd: r.offAtEnd,
        enabled: r.enabled,
        state,
        createdAt: r.createdAt.toISOString(),
      };
    });
  }

  async scheduleDto(id: string): Promise<SignageSchedule> {
    const s = (await this.listSchedules()).find((x) => x.id === id);
    if (!s) throw new NotFoundException("Schedule entry not found");
    return s;
  }

  /** Each item must name something that exists. */
  private async checkScheduleItems(items: SignageScheduleItem[]): Promise<void> {
    for (const it of items) await this.checkTarget(it.targetType, it.targetId);
    for (const pid of new Set(items.map((i) => i.playlistId))) await this.getPlaylist(pid);
  }

  /** Replaces an entry's items and keeps the first one in the entry's own columns (see `signageScheduleItems`). */
  private async writeScheduleItems(tx: Pick<Db, "insert" | "delete" | "update">, scheduleId: string, items: SignageScheduleItem[]): Promise<void> {
    await tx.delete(signageScheduleItems).where(eq(signageScheduleItems.scheduleId, scheduleId));
    await tx.insert(signageScheduleItems).values(items.map((it, position) => ({ scheduleId, position, targetType: it.targetType, targetId: it.targetType === "all" ? null : it.targetId, playlistId: it.playlistId })));
    const first = items[0]!;
    await tx.update(signageSchedules).set({ targetType: first.targetType, targetId: first.targetType === "all" ? null : first.targetId, playlistId: first.playlistId }).where(eq(signageSchedules.id, scheduleId));
  }

  /** Refuse an entry that would be on at the same moment, on a common screen, at the same priority as another (409, names it). */
  private async assertNoConflict(id: string | null, name: string, v: SignageScheduleRule & { priority: number; enabled: boolean }, items: SignageScheduleItem[]): Promise<void> {
    if (!v.enabled) return;
    const [others, groupsBy, tz] = await Promise.all([this.compileSchedules(), this.groupIdsByScreen(), this.zone()]);
    const members = new Map<string, string[]>();
    for (const [screenId, gids] of groupsBy) for (const g of gids) members.set(g, [...(members.get(g) ?? []), screenId]);
    const byId = new Map<string, { id: string; name: string; at: Date }>();
    for (const it of items) {
      const candidate = scheduleRowToCompile({
        id: id ?? "00000000-0000-0000-0000-000000000000",
        name,
        kind: v.kind,
        targetType: it.targetType,
        targetId: it.targetId,
        playlistId: it.playlistId,
        priority: v.priority,
        startsAt: v.startsAt ? new Date(v.startsAt) : null,
        endsAt: v.endsAt ? new Date(v.endsAt) : null,
        daysOfWeek: v.daysOfWeek,
        monthWeeks: v.monthWeeks,
        startTime: v.startTime,
        endTime: v.endTime,
        startDate: v.startDate,
        endDate: v.endDate,
        forcePowerOn: false,
        offAtEnd: false,
        enabled: true,
        createdBy: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      for (const c of signageScheduleConflicts(candidate, others, members, tz, new Date())) {
        const have = byId.get(c.id);
        if (!have || c.at < have.at) byId.set(c.id, c);
      }
    }
    const found = [...byId.values()].sort((p, q) => p.at.getTime() - q.at.getTime());
    const first = found[0];
    if (!first) return;
    const more = found.length > 1 ? ` It also overlaps ${found.length - 1} other entr${found.length === 2 ? "y" : "ies"} at that priority.` : "";
    throw new ConflictException(
      `This overlaps "${first.name}" on the same screen at the same priority (${signagePriorityLabel(v.priority)}), first on ${signageMomentText(first.at, tz)}. Pick a different priority for one of them, so it is clear which one shows.${more}`,
    );
  }

  async createSchedule(input: CreateSignageScheduleInput, userId: string | null): Promise<SignageSchedule> {
    const { items, ...rest } = input;
    const v = normaliseSignageSchedule({ ...rest, items });
    await this.checkScheduleItems(items);
    await this.assertNoConflict(null, v.name, v, items);
    const first = items[0]!;
    const id = await this.db.transaction(async (tx) => {
      const [r] = await tx
        .insert(signageSchedules)
        .values({
          ...rest,
          targetType: first.targetType,
          targetId: first.targetType === "all" ? null : first.targetId,
          playlistId: first.playlistId,
          startsAt: v.startsAt ? new Date(v.startsAt) : null,
          endsAt: v.endsAt ? new Date(v.endsAt) : null,
          createdBy: userId,
        })
        .returning({ id: signageSchedules.id });
      await this.writeScheduleItems(tx as never, r!.id, items);
      return r!.id;
    });
    await this.markDirty();
    return this.scheduleDto(id);
  }

  /** `mayChange` is asked about the entry as it is and as it would become; it throws when the person may not. */
  async updateSchedule(id: string, input: UpdateSignageScheduleInput, mayChange?: (items: SignageScheduleItem[]) => void): Promise<SignageSchedule> {
    const before = await this.scheduleDto(id);
    mayChange?.(before.items);
    let items: SignageScheduleItem[] = before.items.map(({ targetType, targetId, playlistId }) => ({ targetType, targetId, playlistId }));
    const short = input.targetType !== undefined || input.targetId !== undefined || input.playlistId !== undefined;
    if (input.items && short) throw new BadRequestException("Send either items or targetType, targetId and playlistId, not both");
    if (input.items) items = input.items.map((it) => ({ targetType: it.targetType, targetId: it.targetType === "all" ? null : it.targetId, playlistId: it.playlistId }));
    else if (short) {
      if (items.length !== 1) throw new BadRequestException("This entry has several screens: send items to change them");
      const one = items[0]!;
      const targetType = input.targetType ?? one.targetType;
      items = [{ targetType, targetId: targetType === "all" ? null : input.targetId === undefined ? (input.targetType !== undefined && input.targetType !== one.targetType ? null : one.targetId) : input.targetId, playlistId: input.playlistId ?? one.playlistId }];
    }
    mayChange?.(items);
    const { items: _i, targetType: _t, targetId: _g, playlistId: _p, ...fields } = input;
    const merged = normaliseSignageSchedule({ ...before, ...fields, items });
    const problem = signageScheduleProblem(merged);
    if (problem) throw new BadRequestException(problem);
    if (input.items || short) await this.checkScheduleItems(items);
    await this.assertNoConflict(id, merged.name, merged, items);
    await this.db.transaction(async (tx) => {
      await tx
        .update(signageSchedules)
        .set({
          name: merged.name,
          kind: merged.kind,
          priority: merged.priority,
          startsAt: merged.startsAt ? new Date(merged.startsAt) : null,
          endsAt: merged.endsAt ? new Date(merged.endsAt) : null,
          daysOfWeek: merged.daysOfWeek,
          monthWeeks: merged.monthWeeks,
          startTime: merged.startTime,
          endTime: merged.endTime,
          startDate: merged.startDate,
          endDate: merged.endDate,
          forcePowerOn: merged.forcePowerOn,
          offAtEnd: merged.offAtEnd,
          enabled: merged.enabled,
          updatedAt: new Date(),
        })
        .where(eq(signageSchedules.id, id));
      await this.writeScheduleItems(tx as never, id, items);
    });
    await this.markDirty();
    return this.scheduleDto(id);
  }

  /** "End now" for a one-time entry: it stops at once (started), or is removed (not started yet). */
  async endSchedule(id: string): Promise<SignageSchedule | { ok: true }> {
    const s = await this.scheduleDto(id);
    if (s.kind !== "once") throw new BadRequestException("Only a one-time entry can be ended now; switch a repeating one off instead.");
    if (s.startsAt && Date.parse(s.startsAt) > Date.now()) {
      await this.db.delete(signageSchedules).where(eq(signageSchedules.id, id));
      await this.markDirty();
      return { ok: true };
    }
    await this.db.update(signageSchedules).set({ endsAt: new Date(), updatedAt: new Date() }).where(and(eq(signageSchedules.id, id), sql`${signageSchedules.endsAt} > now()`));
    await this.markDirty();
    return this.scheduleDto(id);
  }

  async deleteSchedule(id: string): Promise<void> {
    const res = await this.db.delete(signageSchedules).where(eq(signageSchedules.id, id)).returning({ id: signageSchedules.id });
    if (!res.length) throw new NotFoundException("Schedule entry not found");
    await this.markDirty();
  }

  /**
   * Converts rows from before migration 0093 (idempotent, run by the `signage-schedule-adopt` job): old weekly rows get a kind
   * and a 1-5 priority, and each old event becomes a one-time entry with the same id (a conditional write each, so two nodes
   * or a crash halfway are harmless). CockroachDB cannot write a column in the migration that adds it, hence a job.
   */
  async adoptLegacySchedules(): Promise<number> {
    let changed = 0;
    const legacy = await this.db.select({ id: signageSchedules.id, priority: signageSchedules.priority }).from(signageSchedules).where(isNull(signageSchedules.kind));
    for (const r of legacy) {
      const res = await this.db
        .update(signageSchedules)
        .set({ kind: "weekly", priority: legacySignagePriority(r.priority, false) })
        .where(and(eq(signageSchedules.id, r.id), isNull(signageSchedules.kind)))
        .returning({ id: signageSchedules.id });
      changed += res.length;
    }
    const events = await this.db.select().from(signageOverrides);
    for (const o of events) {
      await this.db.transaction(async (tx) => {
        await tx
          .insert(signageSchedules)
          .values({
            id: o.id,
            name: o.name,
            kind: "once",
            targetType: o.targetType,
            targetId: o.targetType === "all" ? null : o.targetId,
            playlistId: o.playlistId,
            priority: legacySignagePriority(o.priority, true),
            startsAt: o.startsAt,
            endsAt: o.endsAt,
            daysOfWeek: [],
            forcePowerOn: o.forcePowerOn,
            enabled: true,
            createdBy: o.createdBy,
            createdAt: o.createdAt,
          })
          .onConflictDoNothing();
        await tx.delete(signageOverrides).where(eq(signageOverrides.id, o.id));
      });
      changed++;
    }
    // An entry with no item rows (made before migration 0117, or by a node still on the release before it) gets its one item.
    const bare = await this.db
      .select()
      .from(signageSchedules)
      .where(sql`NOT EXISTS (SELECT 1 FROM signage_schedule_items i WHERE i.schedule_id = ${signageSchedules.id})`)
      .limit(200);
    for (const r of bare) {
      const res = await this.db
        .insert(signageScheduleItems)
        .values({ scheduleId: r.id, position: 0, targetType: r.targetType, targetId: r.targetType === "all" ? null : r.targetId, playlistId: r.playlistId })
        .returning({ id: signageScheduleItems.id });
      changed += res.length;
    }
    if (changed) await this.markDirty();
    return changed;
  }

  // ------------------------------------------------------------ power schedules

  async listPower(): Promise<SignagePowerSchedule[]> {
    const [rows, names] = await Promise.all([this.db.select().from(signagePowerSchedules).orderBy(asc(signagePowerSchedules.name)), this.targetNames()]);
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      targetType: r.targetType as SignageTargetType,
      targetId: r.targetId,
      targetName: r.targetType === "all" ? "All screens" : (names.get(r.targetId ?? "") ?? "(deleted)"),
      daysOfWeek: r.daysOfWeek,
      onTime: r.onTime,
      offTime: r.offTime,
      startDate: r.startDate,
      endDate: r.endDate,
      enabled: r.enabled,
    }));
  }

  async createPower(input: CreateSignagePowerScheduleInput): Promise<SignagePowerSchedule> {
    await this.requirePowerTimes();
    await this.checkTarget(input.targetType, input.targetId);
    const [r] = await this.db.insert(signagePowerSchedules).values({ ...input, targetId: input.targetType === "all" ? null : input.targetId }).returning();
    await this.markDirty();
    return (await this.listPower()).find((p) => p.id === r!.id)!;
  }

  async updatePower(id: string, input: UpdateSignagePowerScheduleInput): Promise<SignagePowerSchedule> {
    await this.requirePowerTimes();
    const [before] = await this.db.select().from(signagePowerSchedules).where(eq(signagePowerSchedules.id, id)).limit(1);
    if (!before) throw new NotFoundException("Power schedule not found");
    const merged = { ...before, ...input };
    const problem = signageRangeProblem(merged);
    if (problem) throw new BadRequestException(problem);
    await this.checkTarget(merged.targetType as SignageTargetType, merged.targetId);
    await this.db.update(signagePowerSchedules).set({ ...input, ...(merged.targetType === "all" ? { targetId: null } : {}) }).where(eq(signagePowerSchedules.id, id));
    await this.markDirty();
    return (await this.listPower()).find((p) => p.id === id)!;
  }

  async deletePower(id: string): Promise<void> {
    const res = await this.db.delete(signagePowerSchedules).where(eq(signagePowerSchedules.id, id)).returning({ id: signagePowerSchedules.id });
    if (!res.length) throw new NotFoundException("Power schedule not found");
    await this.markDirty();
  }

  // ------------------------------------------------------------ helpers for other services

  /** Members of the admin group or of any group with the Signage module (any tier): who hears about signage problems. */
  async recipientIds(adminOnly = false): Promise<string[]> {
    const rows = await this.db
      .selectDistinct({ id: users.id })
      .from(users)
      .innerJoin(groupMemberships, eq(groupMemberships.userId, users.id))
      .innerJoin(groups, eq(groups.id, groupMemberships.groupId))
      .leftJoin(groupModuleAccess, and(eq(groupModuleAccess.groupId, groups.id), eq(groupModuleAccess.moduleKey, "signage"), adminOnly ? eq(groupModuleAccess.tier, "admin") : undefined))
      .where(and(eq(users.isActive, true), isNull(users.deletedAt), or(eq(groups.name, "admin"), isNotNull(groupModuleAccess.groupId))));
    return rows.map((r) => r.id);
  }

  async deviceByScreen(): Promise<Map<string, typeof signageDevices.$inferSelect>> {
    const rows = await this.db.select().from(signageDevices).where(isNotNull(signageDevices.screenId));
    return new Map(rows.map((d) => [d.screenId!, d]));
  }
}

type ScheduleRow = typeof signageSchedules.$inferSelect;
type ScheduleItemRow = typeof signageScheduleItems.$inferSelect;

/** An entry's items: its item rows, or the one its own columns hold (an entry written before items existed, or by a node that does not have them yet). */
export function scheduleItemsOfRow(row: ScheduleRow, items: ScheduleItemRow[] | undefined): SignageScheduleItem[] {
  if (items?.length) return items.map((i) => ({ targetType: i.targetType as SignageTargetType, targetId: i.targetType === "all" ? null : i.targetId, playlistId: i.playlistId }));
  return [{ targetType: row.targetType as SignageTargetType, targetId: row.targetType === "all" ? null : row.targetId, playlistId: row.playlistId }];
}

/** An entry as the compiler reads it: one `CompileSchedule` per item. */
export function expandScheduleRow(row: ScheduleRow, items: ScheduleItemRow[] | undefined): CompileSchedule[] {
  return scheduleItemsOfRow(row, items).map((it) => scheduleRowToCompile({ ...row, targetType: it.targetType, targetId: it.targetId, playlistId: it.playlistId }));
}

/** A stored row as the compiler and the conflict check read it (rows from before migration 0093 read as weekly, 1-5 priority). */
export function scheduleRowToCompile(r: typeof signageSchedules.$inferSelect): CompileSchedule {
  const legacy = r.kind === null;
  return {
    id: r.id,
    name: r.name,
    kind: (r.kind ?? "weekly") as SignageScheduleKind,
    targetType: r.targetType as SignageTargetType,
    targetId: r.targetType === "all" ? null : r.targetId,
    playlistId: r.playlistId,
    priority: legacy ? legacySignagePriority(r.priority, false) : r.priority,
    startsAt: r.startsAt,
    endsAt: r.endsAt,
    daysOfWeek: r.daysOfWeek ?? [],
    monthWeeks: r.monthWeeks ?? null,
    startTime: r.startTime,
    endTime: r.endTime,
    startDate: r.startDate,
    endDate: r.endDate,
    forcePowerOn: r.forcePowerOn,
    offAtEnd: r.offAtEnd,
    enabled: r.enabled,
    createdAt: r.createdAt,
  };
}

/** The columns a screen's resolution is stored as. */
export function resolutionColumns(resolution: SignageResolution): { width: number; height: number } {
  const m = SIGNAGE_RESOLUTION_MODES[resolution];
  return { width: m.width, height: m.height };
}

/** The resolution a screen's stored size stands for (a size that is none of the three reads as 1080p). */
export function resolutionOf(width: number, height: number): SignageResolution {
  return SIGNAGE_RESOLUTIONS.find((r) => SIGNAGE_RESOLUTION_MODES[r].width === width && SIGNAGE_RESOLUTION_MODES[r].height === height) ?? "1080p";
}
