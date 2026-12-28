import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, PayloadTooLargeException, Post, Put, Query, Req, Res } from "@nestjs/common";
import type { FastifyReply, FastifyRequest } from "fastify";
import {
  FLOOR_IMAGE_MAX_BYTES,
  PERMISSIONS,
  createFloorBuildingSchema,
  createFloorSchema,
  floorImageQuerySchema,
  saveFloorPlacementsSchema,
  updateFloorBuildingSchema,
  updateFloorSchema,
} from "@lampstand/shared";
import { RequirePermissions } from "../auth/permissions.decorator";
import { CurrentUser, type AuthenticatedUser } from "../auth/current-user.decorator";
import { SessionOnly } from "../auth/session-only.decorator";
import { Audited } from "../audit/audit.decorator";
import { contentDisposition } from "../attachments/content-disposition";
import { SignageFloorService } from "./floorplan.service";
import { parse } from "./signage.controller";

const idParam = (p: Record<string, string>) => p.id ?? null;

/** The signage floor plan (docs/signage.md "Floor plan"): reading is the module's user tier, laying it out the admin tier. */
@Controller("signage/floorplan")
export class SignageFloorController {
  constructor(private readonly floors: SignageFloorService) {}

  @Get()
  @RequirePermissions(PERMISSIONS.SIGNAGE_READ_ANY)
  get() {
    return this.floors.get();
  }

  @Post("buildings")
  @RequirePermissions(PERMISSIONS.SIGNAGE_ADMIN)
  @Audited({ action: "signage.floorplan.building_create", resourceType: "signage_building" })
  createBuilding(@Body() body: unknown) {
    return this.floors.createBuilding(parse(createFloorBuildingSchema, body).name);
  }

  @Patch("buildings/:id")
  @RequirePermissions(PERMISSIONS.SIGNAGE_ADMIN)
  @Audited({ action: "signage.floorplan.building_rename", resourceType: "signage_building", resourceIdFromParams: idParam })
  renameBuilding(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.floors.renameBuilding(id, parse(updateFloorBuildingSchema, body).name);
  }

  @Delete("buildings/:id")
  @HttpCode(204)
  @RequirePermissions(PERMISSIONS.SIGNAGE_ADMIN)
  @Audited({ action: "signage.floorplan.building_delete", resourceType: "signage_building", resourceIdFromParams: idParam })
  async deleteBuilding(@Param("id", ParseUUIDPipe) id: string) {
    await this.floors.deleteBuilding(id);
  }

  @Post("floors")
  @RequirePermissions(PERMISSIONS.SIGNAGE_ADMIN)
  @Audited({ action: "signage.floorplan.floor_create", resourceType: "signage_floor" })
  createFloor(@Body() body: unknown) {
    const b = parse(createFloorSchema, body);
    return this.floors.createFloor(b.buildingId, b.name);
  }

  @Patch("floors/:id")
  @RequirePermissions(PERMISSIONS.SIGNAGE_ADMIN)
  @Audited({ action: "signage.floorplan.floor_update", resourceType: "signage_floor", resourceIdFromParams: idParam })
  updateFloor(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.floors.updateFloor(id, parse(updateFloorSchema, body));
  }

  @Delete("floors/:id")
  @HttpCode(204)
  @RequirePermissions(PERMISSIONS.SIGNAGE_ADMIN)
  @Audited({ action: "signage.floorplan.floor_delete", resourceType: "signage_floor", resourceIdFromParams: idParam })
  async deleteFloor(@Param("id", ParseUUIDPipe) id: string) {
    await this.floors.deleteFloor(id);
  }

  @Put("floors/:id/screens")
  @HttpCode(204)
  @RequirePermissions(PERMISSIONS.SIGNAGE_ADMIN)
  @Audited({ action: "signage.floorplan.place", resourceType: "signage_floor", resourceIdFromParams: idParam })
  async place(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    await this.floors.savePlacements(id, parse(saveFloorPlacementsSchema, body).placements);
  }

  @Get("floors/:id/image")
  @RequirePermissions(PERMISSIONS.SIGNAGE_READ_ANY)
  async image(@Param("id", ParseUUIDPipe) id: string, @Query() query: unknown, @Res() reply: FastifyReply) {
    const img = await this.floors.openImage(id, parse(floorImageQuerySchema, query).theme);
    // The page asks for `?v=<picture id>`, so a replaced picture is another address and this may be kept.
    void reply
      .header("content-type", img.contentType)
      .header("x-content-type-options", "nosniff")
      .header("content-disposition", contentDisposition("inline", img.filename))
      .header("cache-control", "private, max-age=86400")
      .send(img.stream);
  }

  @Post("floors/:id/image")
  @SessionOnly()
  @RequirePermissions(PERMISSIONS.SIGNAGE_ADMIN)
  @Audited({ action: "signage.floorplan.image", resourceType: "signage_floor", resourceIdFromParams: idParam })
  async uploadImage(@Param("id", ParseUUIDPipe) id: string, @Query() query: unknown, @Req() req: FastifyRequest, @CurrentUser() user: AuthenticatedUser) {
    const { theme } = parse(floorImageQuerySchema, query);
    const part = await (req as FastifyRequest & {
      file: () => Promise<{ filename: string; file: NodeJS.ReadableStream & { truncated?: boolean } } | undefined>;
    }).file();
    if (!part) throw new BadRequestException("multipart 'file' field is required");
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of part.file) {
      const b = chunk as Buffer;
      size += b.length;
      if (size <= FLOOR_IMAGE_MAX_BYTES) chunks.push(b);
    }
    if (part.file.truncated === true || size > FLOOR_IMAGE_MAX_BYTES) throw new PayloadTooLargeException(`The picture is larger than ${FLOOR_IMAGE_MAX_BYTES / (1024 * 1024)} MiB. Save it smaller (about 2000 px wide is plenty).`);
    await this.floors.setImage(id, theme, user.id, { filename: part.filename, bytes: Buffer.concat(chunks) });
    return this.floors.get();
  }

  @Delete("floors/:id/image")
  @HttpCode(204)
  @RequirePermissions(PERMISSIONS.SIGNAGE_ADMIN)
  @Audited({ action: "signage.floorplan.image_remove", resourceType: "signage_floor", resourceIdFromParams: idParam })
  async removeImage(@Param("id", ParseUUIDPipe) id: string, @Query() query: unknown) {
    await this.floors.removeImage(id, parse(floorImageQuerySchema, query).theme);
  }
}
