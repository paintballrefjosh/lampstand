import { BadRequestException, Body, Controller, Delete, ForbiddenException, Get, Param, ParseUUIDPipe, Patch, PayloadTooLargeException, Post, Put, Query, Req, Res } from "@nestjs/common";
import type { FastifyReply, FastifyRequest } from "fastify";
import {
  PERMISSIONS,
  PLAN_IMAGE_MAX_BYTES,
  composeBackgroundSchema,
  createCameraSchema,
  eventFigure,
  type AttendanceEvent,
  type AttendanceEventDetail,
  createAttendanceEventSchema,
  createSeriesSchema,
  enterCountsSchema,
  savePlanSchema,
  updateCameraSchema,
  updateAttendanceEventSchema,
  updateSeriesSchema,
} from "@lampstand/shared";
import { RequirePermissions } from "../auth/permissions.decorator";
import { OperationalOnly } from "../auth/operational-only.decorator";
import { CurrentUser, type AuthenticatedUser } from "../auth/current-user.decorator";
import { Audited } from "../audit/audit.decorator";
import { contentDisposition } from "../attachments/content-disposition";
import { SettingsService } from "../settings/settings.service";
import { PlansService } from "./plans.service";
import { EventsService } from "./events.service";
import { CamerasService } from "./cameras.service";

const READ = PERMISSIONS.ATTENDANCE_READ_ANY;
const WRITE = PERMISSIONS.ATTENDANCE_WRITE_ANY;
const ADMIN = PERMISSIONS.ATTENDANCE_ADMIN;

function parse<T>(schema: { safeParse: (v: unknown) => { success: true; data: T } | { success: false; error: { flatten: () => unknown } } }, body: unknown): T {
  const parsed = schema.safeParse(body ?? {});
  if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
  return parsed.data;
}

function date(v: string | undefined, name: string): Date | undefined {
  if (!v) return undefined;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw new BadRequestException(`${name} is not a date.`);
  return d;
}

/** An event that is on now shows no numbers to a viewer who may not see live counts. */
function hideLiveEvent<T extends AttendanceEvent>(e: T): T {
  return e.phase === "now" ? { ...e, counts: eventFigure(null, null), boxesCounted: 0 } : e;
}

function hideLiveDetail(e: AttendanceEventDetail): AttendanceEventDetail {
  return e.phase === "now" ? { ...hideLiveEvent(e), entries: [], latest: {} } : e;
}

const uuidOrUndefined = (v?: string) => (v && /^[0-9a-f-]{36}$/i.test(v) ? v : undefined);

/**
 * Attendance (docs/attendance.md): read = the module's user tier (dashboard, events, counts; the live numbers of an event in
 * progress only when the setting allows), write = moderator (enter counts), admin = everything else: events and series,
 * floor plans and count boxes, cameras, closing and deleting.
 */
@Controller("attendance")
export class AttendanceController {
  constructor(
    private readonly plans: PlansService,
    private readonly events: EventsService,
    private readonly cameras: CamerasService,
    private readonly settings: SettingsService,
  ) {}

  /**
   * Whether this reader may see the numbers of an event that is on right now. Counters and admins always do; a read-only
   * viewer only when an admin switched `attendance.live_counts_for_viewers` on. Left out of the answer itself, not the page.
   */
  private async seesLive(user: AuthenticatedUser): Promise<boolean> {
    if (user.permissions.includes(WRITE) || user.permissions.includes(ADMIN)) return true;
    return (await this.settings.get("attendance.live_counts_for_viewers").catch(() => false)) === true;
  }

  // ---- dashboard and rooms ----

  @Get("dashboard")
  @RequirePermissions(READ)
  async dashboard(@CurrentUser() user: AuthenticatedUser, @Query("from") from?: string, @Query("to") to?: string, @Query("location") location?: string, @Query("series") series?: string) {
    const end = date(to, "to") ?? new Date();
    const start = date(from, "from") ?? new Date(end.getTime() - 365 * 24 * 3_600_000);
    return this.events.dashboard(start, end, { locationId: uuidOrUndefined(location), seriesId: uuidOrUndefined(series), hideLive: !(await this.seesLive(user)) });
  }

  @Get("rooms")
  @RequirePermissions(READ)
  rooms() {
    return this.plans.rooms();
  }

  /**
   * The state of every seat of a room, from its fisheye cameras' latest readings: free, taken, or unknown (no camera sees it well, or
   * nothing recent). Live numbers, so it follows the same rule as an event in progress: counters and admins always, a read-only viewer
   * only when an admin switched live counts on for viewers. Colors and positions only; no camera picture.
   */
  @Get("rooms/:locationId/seats")
  @RequirePermissions(READ)
  async roomSeats(@Param("locationId", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    if (!(await this.seesLive(user))) throw new ForbiddenException("Live seat availability is shown to counters and admins. An admin can turn it on for everyone in Attendance Settings.");
    return this.cameras.roomSeats(id);
  }

  // ---- floor plans ----

  @Get("plans/:locationId")
  @RequirePermissions(READ)
  plan(@Param("locationId", ParseUUIDPipe) id: string) {
    return this.plans.get(id);
  }

  @Put("plans/:locationId")
  @RequirePermissions(ADMIN)
  @Audited({ action: "attendance.plan.save", resourceType: "attendance_plan", resourceIdFromParams: (p) => p.locationId ?? null })
  savePlan(@Param("locationId", ParseUUIDPipe) id: string, @Body() body: unknown, @CurrentUser() user: AuthenticatedUser) {
    return this.plans.save(id, parse(savePlanSchema, body), user.id);
  }

  @Get("plans/:locationId/image")
  @RequirePermissions(READ)
  async planImage(@Param("locationId", ParseUUIDPipe) id: string, @Res() reply: FastifyReply) {
    const img = await this.plans.openImage(id);
    // The page asks for `?v=<picture id>`, so a replaced picture is a different address and this may be kept.
    void reply
      .header("content-type", img.contentType)
      .header("x-content-type-options", "nosniff")
      .header("content-disposition", contentDisposition("inline", img.filename))
      .header("cache-control", "private, max-age=86400")
      .send(img.stream);
  }

  @Post("plans/:locationId/image")
  @RequirePermissions(ADMIN)
  @Audited({ action: "attendance.plan.image", resourceType: "attendance_plan", resourceIdFromParams: (p) => p.locationId ?? null })
  async uploadImage(@Param("locationId", ParseUUIDPipe) id: string, @Req() req: FastifyRequest, @CurrentUser() user: AuthenticatedUser) {
    const part = await (req as FastifyRequest & {
      file: () => Promise<{ filename: string; file: NodeJS.ReadableStream & { truncated?: boolean } } | undefined>;
    }).file();
    if (!part) throw new BadRequestException("multipart 'file' field is required");
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of part.file) {
      const b = chunk as Buffer;
      size += b.length;
      if (size <= PLAN_IMAGE_MAX_BYTES) chunks.push(b);
    }
    if (part.file.truncated === true || size > PLAN_IMAGE_MAX_BYTES) throw new PayloadTooLargeException(`The picture is larger than ${PLAN_IMAGE_MAX_BYTES / (1024 * 1024)} MiB. Save it smaller (about 2000 px wide is plenty).`);
    return this.plans.setImage(id, user.id, { filename: part.filename, bytes: Buffer.concat(chunks) });
  }

  @Delete("plans/:locationId/image")
  @RequirePermissions(ADMIN)
  @Audited({ action: "attendance.plan.image_remove", resourceType: "attendance_plan", resourceIdFromParams: (p) => p.locationId ?? null })
  removeImage(@Param("locationId", ParseUUIDPipe) id: string) {
    return this.plans.removeImage(id);
  }

  // ---- events and counts ----

  @Get("events")
  @RequirePermissions(READ)
  async listEvents(@CurrentUser() user: AuthenticatedUser, @Query("from") from?: string, @Query("to") to?: string, @Query("location") location?: string, @Query("series") series?: string) {
    const list = await this.events.list({ from: date(from, "from"), to: date(to, "to"), locationId: uuidOrUndefined(location), seriesId: uuidOrUndefined(series) });
    return (await this.seesLive(user)) ? list : list.map(hideLiveEvent);
  }

  @Post("events")
  @RequirePermissions(ADMIN)
  @Audited({ action: "attendance.event.create", resourceType: "attendance_event" })
  createEvent(@Body() body: unknown, @CurrentUser() user: AuthenticatedUser) {
    return this.events.create(parse(createAttendanceEventSchema, body), user.id);
  }

  @Get("events/:id")
  @RequirePermissions(READ)
  async event(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: AuthenticatedUser) {
    const e = await this.events.get(id);
    return (await this.seesLive(user)) ? e : hideLiveDetail(e);
  }

  @Patch("events/:id")
  @RequirePermissions(ADMIN)
  @Audited({ action: "attendance.event.update", resourceType: "attendance_event", resourceIdFromParams: (p) => p.id ?? null })
  updateEvent(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.events.update(id, parse(updateAttendanceEventSchema, body));
  }

  @Post("events/:id/counts")
  @RequirePermissions(WRITE)
  @Audited({ action: "attendance.count.enter", resourceType: "attendance_event", resourceIdFromParams: (p) => p.id ?? null })
  enter(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown, @CurrentUser() user: AuthenticatedUser) {
    return this.events.enter(id, parse(enterCountsSchema, body), user.id);
  }

  @Delete("events/:id")
  @RequirePermissions(ADMIN)
  @Audited({ action: "attendance.event.delete", resourceType: "attendance_event", resourceIdFromParams: (p) => p.id ?? null })
  async removeEvent(@Param("id", ParseUUIDPipe) id: string) {
    await this.events.remove(id);
    return { ok: true };
  }

  // ---- recurring series ----

  @Get("series")
  @RequirePermissions(READ)
  listSeries() {
    return this.events.listSeries();
  }

  @Post("series")
  @RequirePermissions(ADMIN)
  @Audited({ action: "attendance.series.create", resourceType: "attendance_series" })
  createSeries(@Body() body: unknown, @CurrentUser() user: AuthenticatedUser) {
    return this.events.createSeries(parse(createSeriesSchema, body), user.id);
  }

  @Patch("series/:id")
  @RequirePermissions(ADMIN)
  @Audited({ action: "attendance.series.update", resourceType: "attendance_series", resourceIdFromParams: (p) => p.id ?? null })
  updateSeries(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.events.updateSeries(id, parse(updateSeriesSchema, body));
  }

  @Delete("series/:id")
  @RequirePermissions(ADMIN)
  @Audited({ action: "attendance.series.delete", resourceType: "attendance_series", resourceIdFromParams: (p) => p.id ?? null })
  async removeSeries(@Param("id", ParseUUIDPipe) id: string) {
    await this.events.removeSeries(id);
    return { ok: true };
  }

  // ---- cameras ----

  /** Counting by camera needs the bundled vision service: is it there. */
  @Get("vision")
  @RequirePermissions(ADMIN)
  vision() {
    return this.cameras.visionStatus();
  }

  /** The UniFi Protect cameras the camera form can pick (empty with the reason when Protect is off). */
  @Get("cameras/unifi")
  @RequirePermissions(ADMIN)
  unifiCameras() {
    return this.cameras.unifiChoices();
  }

  @Get("cameras")
  @RequirePermissions(WRITE)
  listCameras(@Query("location") location?: string) {
    return this.cameras.list(uuidOrUndefined(location));
  }

  @Post("cameras")
  @RequirePermissions(ADMIN)
  @Audited({ action: "attendance.camera.create", resourceType: "attendance_camera", redactKeys: ["sourceUrl"] })
  createCamera(@Body() body: unknown) {
    return this.cameras.create(parse(createCameraSchema, body));
  }

  @Patch("cameras/:id")
  @RequirePermissions(ADMIN)
  @Audited({ action: "attendance.camera.update", resourceType: "attendance_camera", resourceIdFromParams: (p) => p.id ?? null, redactKeys: ["sourceUrl"] })
  updateCamera(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.cameras.update(id, parse(updateCameraSchema, body));
  }

  @Delete("cameras/:id")
  @RequirePermissions(ADMIN)
  @Audited({ action: "attendance.camera.delete", resourceType: "attendance_camera", resourceIdFromParams: (p) => p.id ?? null })
  async removeCamera(@Param("id", ParseUUIDPipe) id: string) {
    await this.cameras.remove(id);
    return { ok: true };
  }

  /** The camera's latest picture (what it saw at its last reading); counters see it to check the number. */
  @Get("cameras/:id/picture")
  @RequirePermissions(WRITE)
  async cameraPicture(@Param("id", ParseUUIDPipe) id: string, @Res() reply: FastifyReply) {
    const pic = await this.cameras.picture(id);
    if (!pic) {
      void reply.status(404).send({ message: "No picture yet" });
      return;
    }
    void reply
      .header("content-type", "image/jpeg")
      .header("cache-control", "private, no-cache")
      .header("x-content-type-options", "nosniff")
      .header("last-modified", pic.takenAt.toUTCString())
      .send(pic.jpeg);
  }

  /** A picture from the camera now, kept as its latest and not counted: for lining up a fisheye camera. Reaches the camera. */
  @Post("cameras/:id/snapshot")
  @OperationalOnly()
  @RequirePermissions(ADMIN)
  @Audited({ action: "attendance.camera.snapshot", resourceType: "attendance_camera", resourceIdFromParams: (p) => p.id ?? null })
  snapshotCamera(@Param("id", ParseUUIDPipe) id: string) {
    return this.cameras.snapshot(id);
  }

  /** A JPEG saved from the camera's own app, for a camera the dashboard cannot reach (yet). */
  @Post("cameras/:id/picture")
  @RequirePermissions(ADMIN)
  @Audited({ action: "attendance.camera.picture", resourceType: "attendance_camera", resourceIdFromParams: (p) => p.id ?? null })
  async uploadCameraPicture(@Param("id", ParseUUIDPipe) id: string, @Req() req: FastifyRequest) {
    const part = await (req as FastifyRequest & { file: () => Promise<{ file: NodeJS.ReadableStream & { truncated?: boolean } } | undefined> }).file();
    if (!part) throw new BadRequestException("multipart 'file' field is required");
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of part.file) {
      const b = chunk as Buffer;
      size += b.length;
      if (size <= 12 * 1024 * 1024) chunks.push(b);
    }
    if (part.file.truncated === true || size > 12 * 1024 * 1024) throw new PayloadTooLargeException("The picture is larger than 12 MiB.");
    return this.cameras.setPicture(id, Buffer.concat(chunks));
  }

  // ---- a room's picture made from its fisheye cameras ----

  /** A small preview of the flattened, blended picture from the lens setups on the screen (nothing is saved). */
  @Post("plans/:locationId/background/preview")
  @RequirePermissions(ADMIN)
  async previewBackground(@Param("locationId", ParseUUIDPipe) id: string, @Body() body: unknown, @Res() reply: FastifyReply) {
    const input = parse(composeBackgroundSchema, body);
    const room = await this.plans.get(id);
    const ppf = input.ppf ?? Math.min(6, 900 / Math.max(room.widthFt, room.depthFt));
    const out = await this.cameras.composeBackground(id, input, room, "png", ppf);
    void reply.header("content-type", out.contentType).header("cache-control", "no-store").header("x-compose-info", out.info).send(out.data);
  }

  /** Save the lens setups and make the picture the room's background (the same picture an upload would be). */
  @Post("plans/:locationId/background")
  @RequirePermissions(ADMIN)
  @Audited({ action: "attendance.plan.background", resourceType: "attendance_plan", resourceIdFromParams: (p) => p.locationId ?? null })
  async applyBackground(@Param("locationId", ParseUUIDPipe) id: string, @Body() body: unknown, @CurrentUser() user: AuthenticatedUser) {
    const input = parse(composeBackgroundSchema, body);
    const room = await this.plans.get(id);
    const ppf = Math.max(1, Math.min(12, 2000 / Math.max(room.widthFt, room.depthFt)));
    const out = await this.cameras.composeBackground(id, input, room, "jpeg", ppf);
    for (const c of input.cameras) await this.cameras.update(c.cameraId, { fisheye: c.fisheye });
    return this.plans.setImage(id, user.id, { filename: "from-cameras.jpg", bytes: out.data });
  }

  /** Keep the camera's latest picture as the picture of the empty room (what seats are compared with). Uses the stored picture; the camera is not contacted. */
  @Post("cameras/:id/reference")
  @RequirePermissions(ADMIN)
  @Audited({ action: "attendance.camera.reference", resourceType: "attendance_camera", resourceIdFromParams: (p) => p.id ?? null })
  setReference(@Param("id", ParseUUIDPipe) id: string) {
    return this.cameras.setReference(id);
  }

  @Delete("cameras/:id/reference")
  @RequirePermissions(ADMIN)
  @Audited({ action: "attendance.camera.reference_remove", resourceType: "attendance_camera", resourceIdFromParams: (p) => p.id ?? null })
  clearReference(@Param("id", ParseUUIDPipe) id: string) {
    return this.cameras.clearReference(id);
  }

  /** Suggested lens setups that make overlapping cameras agree (nothing saved: the page shows them for review). */
  @Post("plans/:locationId/background/align")
  @RequirePermissions(ADMIN)
  async alignBackground(@Param("locationId", ParseUUIDPipe) id: string, @Body() body: unknown) {
    const input = parse(composeBackgroundSchema, body);
    return this.cameras.alignCameras(id, input, await this.plans.get(id));
  }

  /** One reading now, to check the address, the zone and the confidence. Reaches the camera, so session only. */
  @Post("cameras/:id/read")
  @OperationalOnly()
  @RequirePermissions(ADMIN)
  @Audited({ action: "attendance.camera.read", resourceType: "attendance_camera", resourceIdFromParams: (p) => p.id ?? null })
  readCamera(@Param("id", ParseUUIDPipe) id: string) {
    return this.cameras.readNow(id);
  }
}
