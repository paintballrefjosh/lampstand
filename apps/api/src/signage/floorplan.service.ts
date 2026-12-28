import { BadRequestException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import { asc, eq, inArray } from "drizzle-orm";
import { Readable } from "node:stream";
import { FLOOR_IMAGE_MAX_BYTES, FLOOR_IMAGE_THEMES, type FloorImageTheme, type SignageFloor, type SignageFloorPlacement, type SignageFloorPlan } from "@lampstand/shared";
import { DB, type Db } from "../db/db.module";
import { signageBuildings, signageFloorScreens, signageFloors, signageScreens } from "../db/schema";
import { AttachmentsService } from "../attachments/attachments.service";
import { imageSize } from "../switch-models/image-size";

const PARENT = "signage_floor" as const;

type FloorRow = typeof signageFloors.$inferSelect;

const imageId = (f: FloorRow, theme: FloorImageTheme) => (theme === "dark" ? f.darkImageAttachmentId : f.imageAttachmentId);

function imageColumns(theme: FloorImageTheme, image: { id: string; width: number; height: number } | null) {
  const [id, width, height] = [image?.id ?? null, image?.width ?? null, image?.height ?? null];
  return theme === "dark" ? { darkImageAttachmentId: id, darkImageWidth: width, darkImageHeight: height } : { imageAttachmentId: id, imageWidth: width, imageHeight: height };
}

/** Buildings, floors, the picture under each floor and where the screens sit (docs/signage.md "Floor plan"). */
@Injectable()
export class SignageFloorService {
  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly attachments: AttachmentsService,
  ) {}

  async get(): Promise<SignageFloorPlan> {
    const [buildings, floors, placed] = await Promise.all([
      this.db.select().from(signageBuildings).orderBy(asc(signageBuildings.name)),
      this.db.select().from(signageFloors).orderBy(asc(signageFloors.position), asc(signageFloors.name)),
      this.db.select().from(signageFloorScreens),
    ]);
    const dto = (f: typeof signageFloors.$inferSelect): SignageFloor => ({
      id: f.id,
      name: f.name,
      position: f.position,
      images: {
        light: f.imageAttachmentId ? { width: f.imageWidth, height: f.imageHeight, version: f.imageAttachmentId } : null,
        dark: f.darkImageAttachmentId ? { width: f.darkImageWidth, height: f.darkImageHeight, version: f.darkImageAttachmentId } : null,
      },
      placements: placed.filter((p) => p.floorId === f.id).map((p) => ({ screenId: p.screenId, x: p.x, y: p.y })),
    });
    return { buildings: buildings.map((b) => ({ id: b.id, name: b.name, floors: floors.filter((f) => f.buildingId === b.id).map(dto) })) };
  }

  async createBuilding(name: string) {
    const [b] = await this.db.insert(signageBuildings).values({ name }).returning();
    return b!;
  }

  async renameBuilding(id: string, name: string | undefined) {
    const [b] = await this.db.update(signageBuildings).set(name ? { name } : {}).where(eq(signageBuildings.id, id)).returning();
    if (!b) throw new NotFoundException("Building not found");
    return b;
  }

  async deleteBuilding(id: string): Promise<void> {
    const floors = await this.db.select().from(signageFloors).where(eq(signageFloors.buildingId, id));
    for (const f of floors) await this.deleteImages(f);
    await this.db.delete(signageBuildings).where(eq(signageBuildings.id, id));
  }

  async createFloor(buildingId: string, name: string) {
    const [b] = await this.db.select().from(signageBuildings).where(eq(signageBuildings.id, buildingId)).limit(1);
    if (!b) throw new NotFoundException("Building not found");
    const existing = await this.db.select({ position: signageFloors.position }).from(signageFloors).where(eq(signageFloors.buildingId, buildingId));
    const position = existing.reduce((m, f) => Math.max(m, f.position + 1), 0);
    const [f] = await this.db.insert(signageFloors).values({ buildingId, name, position }).returning();
    return f!;
  }

  async updateFloor(id: string, set: { name?: string; position?: number }) {
    const [f] = await this.db.update(signageFloors).set(set).where(eq(signageFloors.id, id)).returning();
    if (!f) throw new NotFoundException("Floor not found");
    return f;
  }

  async deleteFloor(id: string): Promise<void> {
    const f = await this.floor(id);
    await this.deleteImages(f);
    await this.db.delete(signageFloors).where(eq(signageFloors.id, id));
  }

  private async floor(id: string) {
    const [f] = await this.db.select().from(signageFloors).where(eq(signageFloors.id, id)).limit(1);
    if (!f) throw new NotFoundException("Floor not found");
    return f;
  }

  /** Replaces the screens placed on one floor. A screen listed here leaves any other floor; one left out is taken off this floor. */
  async savePlacements(floorId: string, placements: SignageFloorPlacement[]): Promise<void> {
    await this.floor(floorId);
    const ids = placements.map((p) => p.screenId);
    if (new Set(ids).size !== ids.length) throw new BadRequestException("A screen can be placed once");
    if (ids.length) {
      const known = await this.db.select({ id: signageScreens.id }).from(signageScreens).where(inArray(signageScreens.id, ids));
      if (known.length !== ids.length) throw new BadRequestException("A screen in the list does not exist");
    }
    await this.db.transaction(async (tx) => {
      await tx.delete(signageFloorScreens).where(eq(signageFloorScreens.floorId, floorId));
      if (ids.length) {
        await tx.delete(signageFloorScreens).where(inArray(signageFloorScreens.screenId, ids));
        await tx.insert(signageFloorScreens).values(placements.map((p) => ({ screenId: p.screenId, floorId, x: p.x, y: p.y })));
      }
    });
  }

  async setImage(floorId: string, theme: FloorImageTheme, userId: string, file: { filename: string; bytes: Buffer }) {
    const f = await this.floor(floorId);
    const size = imageSize(file.bytes);
    if (!size) throw new BadRequestException("The picture must be a PNG, JPEG or WebP file.");
    if (file.bytes.length > FLOOR_IMAGE_MAX_BYTES) throw new BadRequestException(`The picture is larger than ${FLOOR_IMAGE_MAX_BYTES / (1024 * 1024)} MiB. Save it smaller (about 2000 px wide is plenty).`);
    const stored = await this.attachments.upload(PARENT, floorId, userId, { filename: file.filename, mimetype: size.type, stream: Readable.from([file.bytes]), sizeLimit: 0 });
    await this.db.update(signageFloors).set(imageColumns(theme, { id: stored.id, width: size.width, height: size.height })).where(eq(signageFloors.id, floorId));
    const old = imageId(f, theme);
    if (old) await this.attachments.delete(PARENT, floorId, old).catch(() => undefined);
  }

  async removeImage(floorId: string, theme: FloorImageTheme): Promise<void> {
    const old = imageId(await this.floor(floorId), theme);
    if (!old) return;
    await this.db.update(signageFloors).set(imageColumns(theme, null)).where(eq(signageFloors.id, floorId));
    await this.attachments.delete(PARENT, floorId, old).catch(() => undefined);
  }

  async openImage(floorId: string, theme: FloorImageTheme): Promise<{ stream: Readable; contentType: string; filename: string }> {
    const id = imageId(await this.floor(floorId), theme);
    if (!id) throw new NotFoundException(`This floor has no ${theme} picture`);
    const { row, storageKey } = await this.attachments.getOne(PARENT, floorId, id);
    return { stream: await this.attachments.openStream(storageKey), contentType: row.contentType, filename: row.filename };
  }

  private async deleteImages(f: FloorRow): Promise<void> {
    for (const theme of FLOOR_IMAGE_THEMES) {
      const id = imageId(f, theme);
      if (id) await this.attachments.delete(PARENT, f.id, id).catch(() => undefined);
    }
  }
}
