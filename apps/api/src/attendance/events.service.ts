import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException, OnModuleInit } from "@nestjs/common";
import { and, asc, eq, gt, gte, inArray, lte, sql } from "drizzle-orm";
import {
  SERIES_HORIZON_DAYS,
  cameraPeak,
  eventFigure,
  eventPhase,
  latestPerBox,
  seriesOccurrences,
  type AttendanceCountEntry,
  type AttendanceDashboard,
  type AttendanceEvent,
  type AttendanceEventDetail,
  type AttendanceSeries,
  type CountSource,
  type CreateAttendanceEventInput,
  type CreateSeriesInput,
  type EnterCountsInput,
  type UpdateAttendanceEventInput,
  type UpdateSeriesInput,
} from "@lampstand/shared";
import { DB, type Db } from "../db/db.module";
import { attendanceCounts, attendanceEvents, attendancePlans, attendanceSeries, locations, users } from "../db/schema";
import { ClusterJobs } from "../cluster/cluster-jobs.service";
import { deleteInBatches } from "../retention/batched-delete";
import { SettingsService } from "../settings/settings.service";

type EventRow = typeof attendanceEvents.$inferSelect;
type SeriesRow = typeof attendanceSeries.$inferSelect;

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
/** Events and counts older than this are no longer pruned: the figure is the record. Camera readings are thinned (see prune). */
const CAMERA_READING_KEEP_DAYS = 400;

/**
 * Attendance events, the weekly series that make them, and the numbers counted (docs/attendance.md). An event's figure is
 * the sum of the latest number of each count box (`latestPerBox`); a box counted again replaces its number, and every entry
 * stays as the event's timeline. Series occurrences are made ahead of time by a job, so a counter just opens the instance.
 */
@Injectable()
export class EventsService implements OnModuleInit {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly jobs: ClusterJobs,
    private readonly settings: SettingsService,
  ) {}

  onModuleInit(): void {
    this.jobs.register({ name: "attendance-series-expand", everyMs: 30 * MIN, initialDelayMs: 20_000, run: async () => void (await this.expandAll()) });
    this.jobs.register({ name: "attendance-prune", everyMs: 12 * 60 * MIN, initialDelayMs: 25 * MIN, run: async () => void (await this.prune()) });
  }

  private async tz(): Promise<string> {
    const v = await this.settings.get("site.timezone").catch(() => "UTC");
    return typeof v === "string" && v ? v : "UTC";
  }

  // ---- events ----

  private async build(rows: EventRow[]): Promise<AttendanceEvent[]> {
    if (rows.length === 0) return [];
    const ids = rows.map((r) => r.id);
    const locIds = [...new Set(rows.map((r) => r.locationId).filter((v): v is string => !!v))];
    const [counts, locs, plans] = await Promise.all([
      this.db
        .select({ eventId: attendanceCounts.eventId, boxId: attendanceCounts.boxId, count: attendanceCounts.count, at: attendanceCounts.at })
        .from(attendanceCounts)
        .where(and(inArray(attendanceCounts.eventId, ids), eq(attendanceCounts.source, "manual"))),
      locIds.length ? this.db.select({ id: locations.id, name: locations.name }).from(locations).where(inArray(locations.id, locIds)) : Promise.resolve([]),
      locIds.length ? this.db.select({ locationId: attendancePlans.locationId, boxes: attendancePlans.boxes }).from(attendancePlans).where(inArray(attendancePlans.locationId, locIds)) : Promise.resolve([]),
    ]);
    const byEvent = new Map<string, typeof counts>();
    for (const c of counts) (byEvent.get(c.eventId) ?? byEvent.set(c.eventId, []).get(c.eventId)!).push(c);
    const locName = new Map(locs.map((l) => [l.id, l.name]));
    const boxIds = new Map(plans.map((p) => [p.locationId, new Set(p.boxes.map((b) => b.id))]));
    const now = new Date();
    return rows.map((r) => {
      const mine = byEvent.get(r.id) ?? [];
      const { byBox, total } = latestPerBox(mine);
      const known = r.locationId ? boxIds.get(r.locationId) : undefined;
      return {
        id: r.id,
        seriesId: r.seriesId,
        title: r.title,
        locationId: r.locationId,
        locationName: r.locationId ? (locName.get(r.locationId) ?? null) : null,
        startsAt: r.startsAt.toISOString(),
        endsAt: r.endsAt.toISOString(),
        notes: r.notes,
        useCameras: r.useCameras,
        closed: r.closed,
        phase: eventPhase(r.startsAt, r.endsAt, now),
        counts: eventFigure(total, r.cameraPeak),
        boxesCounted: [...byBox.keys()].filter((k) => k !== null && (known ? known.has(k) : true)).length,
        boxesTotal: known?.size ?? 0,
      };
    });
  }

  /** Events between `from` and `to` (default: two weeks back to four weeks ahead), soonest first. */
  async list(opts: { from?: Date; to?: Date; locationId?: string; seriesId?: string; limit?: number } = {}): Promise<AttendanceEvent[]> {
    const from = opts.from ?? new Date(Date.now() - 14 * DAY);
    const to = opts.to ?? new Date(Date.now() + 28 * DAY);
    const conds = [gte(attendanceEvents.startsAt, from), lte(attendanceEvents.startsAt, to)];
    if (opts.locationId) conds.push(eq(attendanceEvents.locationId, opts.locationId));
    if (opts.seriesId) conds.push(eq(attendanceEvents.seriesId, opts.seriesId));
    const rows = await this.db.select().from(attendanceEvents).where(and(...conds)).orderBy(asc(attendanceEvents.startsAt)).limit(Math.min(opts.limit ?? 500, 2000));
    return this.build(rows);
  }

  async row(id: string): Promise<EventRow> {
    const [r] = await this.db.select().from(attendanceEvents).where(eq(attendanceEvents.id, id)).limit(1);
    if (!r) throw new NotFoundException("Event not found");
    return r;
  }

  async get(id: string): Promise<AttendanceEventDetail> {
    const r = await this.row(id);
    const [ev] = await this.build([r]);
    const entries = await this.entries(id);
    const { byBox } = latestPerBox(entries.filter((e) => e.source === "manual"));
    const latest: Record<string, number> = {};
    for (const [k, v] of byBox) latest[k ?? ""] = v;
    return { ...ev!, entries, latest };
  }

  private async entries(eventId: string): Promise<AttendanceCountEntry[]> {
    const rows = await this.db
      .select({ c: attendanceCounts, by: users.name })
      .from(attendanceCounts)
      .leftJoin(users, eq(users.id, attendanceCounts.byUserId))
      .where(eq(attendanceCounts.eventId, eventId))
      .orderBy(asc(attendanceCounts.at))
      .limit(5000);
    const ev = await this.row(eventId);
    const labels = new Map<string, string>();
    if (ev.locationId) {
      const [plan] = await this.db.select({ boxes: attendancePlans.boxes }).from(attendancePlans).where(eq(attendancePlans.locationId, ev.locationId)).limit(1);
      for (const b of plan?.boxes ?? []) labels.set(b.id, b.label);
    }
    return rows.map(({ c, by }) => ({
      id: c.id,
      eventId: c.eventId,
      boxId: c.boxId,
      boxLabel: c.boxId ? (labels.get(c.boxId) ?? null) : null,
      source: c.source as CountSource,
      cameraId: c.cameraId,
      count: c.count,
      note: c.note,
      at: c.at.toISOString(),
      byName: by ?? null,
    }));
  }

  private async checkRoom(locationId: string | null | undefined): Promise<void> {
    if (!locationId) return;
    const [l] = await this.db.select({ id: locations.id }).from(locations).where(eq(locations.id, locationId)).limit(1);
    if (!l) throw new BadRequestException("That room does not exist.");
  }

  async create(input: CreateAttendanceEventInput, userId: string): Promise<AttendanceEventDetail> {
    await this.checkRoom(input.locationId);
    const startsAt = new Date(input.startsAt);
    const [row] = await this.db
      .insert(attendanceEvents)
      .values({
        title: input.title,
        locationId: input.locationId,
        startsAt,
        endsAt: new Date(startsAt.getTime() + input.durationMin * MIN),
        notes: input.notes,
        useCameras: input.useCameras,
        createdBy: userId,
      })
      .returning();
    return this.get(row!.id);
  }

  async update(id: string, input: UpdateAttendanceEventInput): Promise<AttendanceEventDetail> {
    const cur = await this.row(id);
    if (input.locationId !== undefined) await this.checkRoom(input.locationId);
    const set: Partial<typeof attendanceEvents.$inferInsert> = { updatedAt: new Date() };
    if (input.title !== undefined) set.title = input.title;
    if (input.locationId !== undefined) set.locationId = input.locationId;
    if (input.notes !== undefined) set.notes = input.notes;
    if (input.useCameras !== undefined) set.useCameras = input.useCameras;
    if (input.closed !== undefined) set.closed = input.closed;
    if (input.startsAt !== undefined || input.durationMin !== undefined) {
      const startsAt = input.startsAt ? new Date(input.startsAt) : cur.startsAt;
      const minutes = input.durationMin ?? Math.round((cur.endsAt.getTime() - cur.startsAt.getTime()) / MIN);
      set.startsAt = startsAt;
      set.endsAt = new Date(startsAt.getTime() + minutes * MIN);
    }
    // Moving an event to another room: the old room's box ids mean nothing there.
    if (input.locationId !== undefined && input.locationId !== cur.locationId) {
      await this.db.delete(attendanceCounts).where(and(eq(attendanceCounts.eventId, id), sql`${attendanceCounts.boxId} IS NOT NULL`, eq(attendanceCounts.source, "manual")));
    }
    await this.db.update(attendanceEvents).set(set).where(eq(attendanceEvents.id, id));
    return this.get(id);
  }

  async remove(id: string): Promise<void> {
    await this.row(id);
    await this.db.delete(attendanceEvents).where(eq(attendanceEvents.id, id));
  }

  // ---- counts ----

  /** Type numbers into boxes. A closed event refuses (409): reopen it first. Nothing is partly written. */
  async enter(id: string, input: EnterCountsInput, userId: string): Promise<AttendanceEventDetail> {
    const ev = await this.row(id);
    if (ev.closed) throw new ConflictException("This event is closed. Reopen it to change the count.");
    let known = new Set<string>();
    if (ev.locationId) {
      const [plan] = await this.db.select({ boxes: attendancePlans.boxes }).from(attendancePlans).where(eq(attendancePlans.locationId, ev.locationId)).limit(1);
      known = new Set((plan?.boxes ?? []).map((b) => b.id));
    }
    for (const e of input.entries) {
      if (e.boxId !== null && !known.has(e.boxId)) throw new BadRequestException("One of the count boxes is not on this room's plan any more. Reload the page.");
    }
    const seen = new Set<string | null>();
    for (const e of input.entries) {
      if (seen.has(e.boxId)) throw new BadRequestException("A box appears twice in one save.");
      seen.add(e.boxId);
    }
    const now = new Date();
    await this.db.insert(attendanceCounts).values(input.entries.map((e) => ({ eventId: id, boxId: e.boxId, source: "manual", count: e.count, note: e.note, at: now, byUserId: userId })));
    await this.db.update(attendanceEvents).set({ updatedAt: now }).where(eq(attendanceEvents.id, id));
    return this.get(id);
  }

  /** Called by the camera reader: one picture's number for one camera, and the event's peak kept up to date. */
  async recordCamera(eventId: string, cameraId: string, count: number): Promise<void> {
    await this.db.insert(attendanceCounts).values({ eventId, boxId: null, source: "camera", cameraId, count });
    const readings = await this.db
      .select({ cameraId: attendanceCounts.cameraId, count: attendanceCounts.count, at: attendanceCounts.at })
      .from(attendanceCounts)
      .where(and(eq(attendanceCounts.eventId, eventId), eq(attendanceCounts.source, "camera")));
    const peak = cameraPeak(readings.filter((r): r is { cameraId: string; count: number; at: Date } => r.cameraId !== null));
    if (peak !== null) await this.db.update(attendanceEvents).set({ cameraPeak: peak }).where(eq(attendanceEvents.id, eventId));
  }

  /** Events whose window is on now (10 minutes of lead-in) that want cameras and are not closed, in `locationId`. */
  async cameraEventsNow(locationId: string, now: Date = new Date()): Promise<EventRow[]> {
    return this.db
      .select()
      .from(attendanceEvents)
      .where(and(eq(attendanceEvents.locationId, locationId), eq(attendanceEvents.useCameras, true), eq(attendanceEvents.closed, false), lte(attendanceEvents.startsAt, new Date(now.getTime() + 10 * MIN)), gt(attendanceEvents.endsAt, now)));
  }

  // ---- dashboard ----

  async dashboard(from: Date, to: Date, opts: { locationId?: string; seriesId?: string; hideLive?: boolean } = {}): Promise<AttendanceDashboard> {
    const events = await this.list({ from, to, locationId: opts.locationId, seriesId: opts.seriesId, limit: 2000 });
    const past = events.filter((e) => (opts.hideLive ? e.phase === "past" : e.phase !== "upcoming"));
    const points = past.map((e) => ({
      eventId: e.id,
      title: e.title,
      seriesId: e.seriesId,
      locationName: e.locationName,
      startsAt: e.startsAt,
      figure: e.counts.figure,
      manual: e.counts.manual,
      cameraPeak: e.counts.cameraPeak,
    }));
    const counted = points.filter((p) => p.figure !== null);
    let best: AttendanceDashboard["summary"]["best"] = null;
    for (const p of counted) if (!best || p.figure! > best.figure) best = { title: p.title, startsAt: p.startsAt, figure: p.figure! };
    return {
      from: from.toISOString(),
      to: to.toISOString(),
      points,
      summary: {
        events: points.length,
        counted: counted.length,
        average: counted.length ? Math.round(counted.reduce((s, p) => s + p.figure!, 0) / counted.length) : null,
        best,
      },
    };
  }

  // ---- series ----

  private toSeries(r: SeriesRow, locName: string | null): AttendanceSeries {
    return {
      id: r.id,
      title: r.title,
      locationId: r.locationId,
      locationName: locName,
      weekdays: [...r.weekdays].sort(),
      startTime: r.startTime,
      durationMin: r.durationMin,
      startsOn: r.startsOn,
      endsOn: r.endsOn,
      useCameras: r.useCameras,
      enabled: r.enabled,
      createdAt: r.createdAt.toISOString(),
    };
  }

  async listSeries(): Promise<AttendanceSeries[]> {
    const rows = await this.db.select({ s: attendanceSeries, loc: locations.name }).from(attendanceSeries).leftJoin(locations, eq(locations.id, attendanceSeries.locationId)).orderBy(asc(attendanceSeries.title));
    return rows.map(({ s, loc }) => this.toSeries(s, loc));
  }

  private async seriesRow(id: string): Promise<SeriesRow> {
    const [r] = await this.db.select().from(attendanceSeries).where(eq(attendanceSeries.id, id)).limit(1);
    if (!r) throw new NotFoundException("Series not found");
    return r;
  }

  async createSeries(input: CreateSeriesInput, userId: string): Promise<AttendanceSeries> {
    await this.checkRoom(input.locationId);
    const [row] = await this.db
      .insert(attendanceSeries)
      .values({ title: input.title, locationId: input.locationId, weekdays: input.weekdays, startTime: input.startTime, durationMin: input.durationMin, startsOn: input.startsOn, endsOn: input.endsOn, useCameras: input.useCameras, enabled: input.enabled, createdBy: userId })
      .returning();
    await this.expand(row!);
    return this.seriesOut(row!.id);
  }

  private async seriesOut(id: string): Promise<AttendanceSeries> {
    return (await this.listSeries()).find((s) => s.id === id)!;
  }

  /**
   * Changing a series changes its FUTURE events that nothing was counted on (title, room, time, cameras); events in the past,
   * or with a count, are history and are left as they are. Occurrences that no longer fit are removed, new ones are made.
   */
  async updateSeries(id: string, input: UpdateSeriesInput): Promise<AttendanceSeries> {
    await this.seriesRow(id);
    if (input.locationId !== undefined) await this.checkRoom(input.locationId);
    const set: Partial<typeof attendanceSeries.$inferInsert> = { updatedAt: new Date() };
    for (const k of ["title", "locationId", "weekdays", "startTime", "durationMin", "startsOn", "endsOn", "useCameras", "enabled"] as const) {
      if (input[k] !== undefined) (set as Record<string, unknown>)[k] = input[k];
    }
    const [row] = await this.db.update(attendanceSeries).set(set).where(eq(attendanceSeries.id, id)).returning();
    const future = await this.db
      .select({ id: attendanceEvents.id })
      .from(attendanceEvents)
      .where(and(eq(attendanceEvents.seriesId, id), gt(attendanceEvents.startsAt, new Date()), eq(attendanceEvents.closed, false), sql`NOT EXISTS (SELECT 1 FROM attendance_counts c WHERE c.event_id = attendance_events.id)`));
    if (future.length) await this.db.delete(attendanceEvents).where(inArray(attendanceEvents.id, future.map((f) => f.id)));
    await this.expand(row!);
    return this.seriesOut(id);
  }

  /** Deleting a series keeps its events (they become one-offs) so no count is lost; future empty ones are removed. */
  async removeSeries(id: string): Promise<void> {
    await this.seriesRow(id);
    await this.db.delete(attendanceEvents).where(and(eq(attendanceEvents.seriesId, id), gt(attendanceEvents.startsAt, new Date()), sql`NOT EXISTS (SELECT 1 FROM attendance_counts c WHERE c.event_id = attendance_events.id)`));
    await this.db.delete(attendanceSeries).where(eq(attendanceSeries.id, id));
  }

  /** Make the series' events for the next four weeks (and the last day, to heal a missed run). Safe to repeat: the unique index skips existing ones. */
  async expand(s: SeriesRow, now: Date = new Date()): Promise<number> {
    if (!s.enabled) return 0;
    const at = seriesOccurrences(s, await this.tz(), new Date(now.getTime() - DAY), new Date(now.getTime() + SERIES_HORIZON_DAYS * DAY));
    if (at.length === 0) return 0;
    const made = await this.db
      .insert(attendanceEvents)
      .values(at.map((startsAt) => ({ seriesId: s.id, title: s.title, locationId: s.locationId, startsAt, endsAt: new Date(startsAt.getTime() + s.durationMin * MIN), useCameras: s.useCameras, createdBy: s.createdBy })))
      .onConflictDoNothing()
      .returning({ id: attendanceEvents.id });
    return made.length;
  }

  async expandAll(): Promise<void> {
    for (const s of await this.db.select().from(attendanceSeries).where(eq(attendanceSeries.enabled, true))) await this.expand(s);
  }

  /** Camera readings of old events go (the event keeps `camera_peak`); the numbers people counted are never removed. */
  async prune(): Promise<number> {
    return deleteInBatches(async (limit) => {
      const res = await this.db.execute(
        sql`DELETE FROM attendance_counts WHERE id IN (SELECT id FROM attendance_counts WHERE source = 'camera' AND at < now() - (${CAMERA_READING_KEEP_DAYS}::int * INTERVAL '1 day') LIMIT ${limit}::int)`,
      );
      return Number((res as { rowCount?: number | null }).rowCount ?? 0);
    });
  }
}
