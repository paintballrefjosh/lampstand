import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { eq, isNotNull } from "drizzle-orm";
import { Readable } from "node:stream";
import { PLAN_IMAGE_MAX_BYTES, normalizePlanObject, planSeats, type AttendancePlan, type SavePlanInput } from "@lampstand/shared";
import { DB, type Db } from "../db/db.module";
import { attendanceCameras, attendancePlans, locations } from "../db/schema";
import { AttachmentsService } from "../attachments/attachments.service";
import { imageSize } from "../switch-models/image-size";

type PlanRow = typeof attendancePlans.$inferSelect;

/** A room's floor plan (docs/attendance.md): the drawing, its count boxes and the picture under it. */
@Injectable()
export class PlansService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly attachments: AttachmentsService,
  ) {}

  private async room(locationId: string) {
    const [loc] = await this.db.select().from(locations).where(eq(locations.id, locationId)).limit(1);
    if (!loc) throw new NotFoundException("Room not found");
    return loc;
  }

  private toPlan(loc: { id: string; name: string; building: string }, row: PlanRow | undefined): AttendancePlan {
    return {
      locationId: loc.id,
      locationName: loc.name,
      building: loc.building,
      widthFt: row?.widthFt ?? 200,
      depthFt: row?.depthFt ?? 150,
      imageOpacity: row?.imageOpacity ?? 0.6,
      hasImage: !!row?.imageAttachmentId,
      imageWidth: row?.imageWidth ?? null,
      imageHeight: row?.imageHeight ?? null,
      imageVersion: row?.imageAttachmentId ?? null,
      objects: row?.objects ?? [],
      boxes: row?.boxes ?? [],
      outline: row?.outline ?? null,
      updatedAt: row ? row.updatedAt.toISOString() : null,
    };
  }

  /** The plan of a room; a room with no drawing yet answers an empty plan of the default size. */
  async get(locationId: string): Promise<AttendancePlan> {
    const loc = await this.room(locationId);
    const [row] = await this.db.select().from(attendancePlans).where(eq(attendancePlans.locationId, locationId)).limit(1);
    return this.toPlan(loc, row);
  }

  /** Every room with its boxes (what the event page and the list need), without the drawn objects; `seats` and `fisheyeCameras` say whether the seat view has anything to show. */
  async rooms(): Promise<Array<{ locationId: string; name: string; building: string; hasPlan: boolean; boxes: number; hasImage: boolean; seats: number; fisheyeCameras: number }>> {
    const [locs, plans, cams] = await Promise.all([
      this.db.select().from(locations),
      this.db.select().from(attendancePlans),
      this.db.select({ locationId: attendanceCameras.locationId }).from(attendanceCameras).where(isNotNull(attendanceCameras.fisheye)),
    ]);
    const by = new Map(plans.map((p) => [p.locationId, p]));
    const fish = new Map<string, number>();
    for (const c of cams) fish.set(c.locationId, (fish.get(c.locationId) ?? 0) + 1);
    return locs
      .map((l) => {
        const p = by.get(l.id);
        return {
          locationId: l.id,
          name: l.name,
          building: l.building,
          hasPlan: !!p && (p.objects.length > 0 || p.boxes.length > 0 || !!p.imageAttachmentId),
          boxes: p?.boxes.length ?? 0,
          hasImage: !!p?.imageAttachmentId,
          seats: planSeats(p?.objects ?? []).length,
          fisheyeCameras: fish.get(l.id) ?? 0,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async save(locationId: string, input: SavePlanInput, userId: string): Promise<AttendancePlan> {
    const loc = await this.room(locationId);
    const objects = input.objects.map(normalizePlanObject);
    // Leaving `outline` out keeps the saved one (an older page); null makes the room a rectangle again.
    const values = { widthFt: input.widthFt, depthFt: input.depthFt, imageOpacity: input.imageOpacity, objects, boxes: input.boxes, ...(input.outline !== undefined ? { outline: input.outline } : {}), updatedBy: userId, updatedAt: new Date() };
    const [row] = await this.db
      .insert(attendancePlans)
      .values({ locationId, ...values })
      .onConflictDoUpdate({ target: attendancePlans.locationId, set: values })
      .returning();
    return this.toPlan(loc, row);
  }

  async setImage(locationId: string, userId: string, file: { filename: string; bytes: Buffer }): Promise<AttendancePlan> {
    const loc = await this.room(locationId);
    const size = imageSize(file.bytes);
    if (!size) throw new BadRequestException("The picture must be a PNG, JPEG or WebP file.");
    if (file.bytes.length > PLAN_IMAGE_MAX_BYTES) throw new BadRequestException(`The picture is larger than ${PLAN_IMAGE_MAX_BYTES / (1024 * 1024)} MiB. Save it smaller (about 2000 px wide is plenty).`);
    const [before] = await this.db.select().from(attendancePlans).where(eq(attendancePlans.locationId, locationId)).limit(1);
    const stored = await this.attachments.upload("attendance_plan", locationId, userId, { filename: file.filename, mimetype: size.type, stream: Readable.from([file.bytes]), sizeLimit: 0 });
    const set = { imageAttachmentId: stored.id, imageWidth: size.width, imageHeight: size.height, updatedBy: userId, updatedAt: new Date() };
    const [row] = await this.db
      .insert(attendancePlans)
      .values({ locationId, ...set })
      .onConflictDoUpdate({ target: attendancePlans.locationId, set })
      .returning();
    if (before?.imageAttachmentId) await this.attachments.delete("attendance_plan", locationId, before.imageAttachmentId).catch(() => undefined);
    return this.toPlan(loc, row);
  }

  async removeImage(locationId: string): Promise<AttendancePlan> {
    const loc = await this.room(locationId);
    const [before] = await this.db.select().from(attendancePlans).where(eq(attendancePlans.locationId, locationId)).limit(1);
    if (!before?.imageAttachmentId) return this.toPlan(loc, before);
    const [row] = await this.db
      .update(attendancePlans)
      .set({ imageAttachmentId: null, imageWidth: null, imageHeight: null, updatedAt: new Date() })
      .where(eq(attendancePlans.locationId, locationId))
      .returning();
    await this.attachments.delete("attendance_plan", locationId, before.imageAttachmentId).catch(() => undefined);
    return this.toPlan(loc, row);
  }

  async openImage(locationId: string): Promise<{ stream: Readable; contentType: string; filename: string }> {
    const [row] = await this.db.select().from(attendancePlans).where(eq(attendancePlans.locationId, locationId)).limit(1);
    if (!row?.imageAttachmentId) throw new NotFoundException("This room has no picture");
    const { row: att, storageKey } = await this.attachments.getOne("attendance_plan", locationId, row.imageAttachmentId);
    return { stream: await this.attachments.openStream(storageKey), contentType: att.contentType, filename: att.filename };
  }
}
