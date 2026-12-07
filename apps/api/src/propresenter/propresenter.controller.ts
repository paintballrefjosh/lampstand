import { Body, Controller, Get, Param, ParseIntPipe, Post, Res, BadRequestException } from "@nestjs/common";
import type { FastifyReply } from "fastify";
import { z } from "zod";
import { PERMISSIONS, propresenterTriggerSchema } from "@lampstand/shared";
import { RequirePermissions } from "../auth/permissions.decorator";
import { OperationalOnly } from "../auth/operational-only.decorator";
import { Audited } from "../audit/audit.decorator";
import { PropresenterService } from "./propresenter.service";

const testBodySchema = z.object({
  host: z.string().max(255).optional(),
  port: z.union([z.number().int().min(1).max(65535), z.string()]).optional(),
  password: z.string().max(256).optional(),
});

@Controller("propresenter")
export class PropresenterController {
  constructor(private readonly pp: PropresenterService) {}

  @Get("health")
  @RequirePermissions(PERMISSIONS.PROPRESENTER_READ_ANY)
  health() {
    return this.pp.health();
  }

  @Get("status")
  @RequirePermissions(PERMISSIONS.PROPRESENTER_READ_ANY)
  status() {
    return this.pp.status();
  }

  @Get("position")
  @RequirePermissions(PERMISSIONS.PROPRESENTER_READ_ANY)
  position() {
    return this.pp.position();
  }

  @Get("deck")
  @RequirePermissions(PERMISSIONS.PROPRESENTER_READ_ANY)
  async deck() {
    return { deck: await this.pp.deck() };
  }

  /** The playlist picker: every playlist, folders nested. Read only. */
  @Get("playlists")
  @RequirePermissions(PERMISSIONS.PROPRESENTER_READ_ANY)
  playlists() {
    return this.pp.playlists().then((playlists) => ({ playlists }));
  }

  /** Which playlist and item is playing now (polled by the playlist view). */
  @Get("playlists/active")
  @RequirePermissions(PERMISSIONS.PROPRESENTER_READ_ANY)
  activePlaylist() {
    return this.pp.activePlaylist();
  }

  @Get("playlists/:uuid")
  @RequirePermissions(PERMISSIONS.PROPRESENTER_READ_ANY)
  playlist(@Param("uuid") uuid: string) {
    return this.pp.playlist(uuid);
  }

  /** The slides of one presentation item, in the arrangement the item plays. For looking only. */
  @Get("playlists/:uuid/items/:index/deck")
  @RequirePermissions(PERMISSIONS.PROPRESENTER_READ_ANY)
  async itemDeck(@Param("uuid") uuid: string, @Param("index", ParseIntPipe) index: number) {
    return { deck: await this.pp.playlistItemDeck(uuid, index) };
  }

  @Get("thumbnail/:uuid/:index")
  @RequirePermissions(PERMISSIONS.PROPRESENTER_READ_ANY)
  async thumbnail(@Param("uuid") uuid: string, @Param("index", ParseIntPipe) index: number, @Res() reply: FastifyReply) {
    const t = await this.pp.thumbnail(uuid, index);
    return reply.header("content-type", t.type).header("cache-control", "private, max-age=60").header("x-content-type-options", "nosniff").send(t.data);
  }

  /** Show one slide. */
  @Post("trigger")
  @OperationalOnly()
  @RequirePermissions(PERMISSIONS.PROPRESENTER_ADMIN)
  @Audited({ action: "propresenter.trigger", resourceType: "propresenter" })
  trigger(@Body() body: unknown) {
    const parsed = propresenterTriggerSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.pp.triggerCue(parsed.data.uuid, parsed.data.index, parsed.data.version);
  }

  @Post("next")
  @OperationalOnly()
  @RequirePermissions(PERMISSIONS.PROPRESENTER_ADMIN)
  @Audited({ action: "propresenter.next", resourceType: "propresenter" })
  next() {
    return this.pp.next();
  }

  @Post("previous")
  @OperationalOnly()
  @RequirePermissions(PERMISSIONS.PROPRESENTER_ADMIN)
  @Audited({ action: "propresenter.previous", resourceType: "propresenter" })
  previous() {
    return this.pp.previous();
  }

  @Post("clear")
  @OperationalOnly()
  @RequirePermissions(PERMISSIONS.PROPRESENTER_ADMIN)
  @Audited({ action: "propresenter.clear", resourceType: "propresenter" })
  clear() {
    return this.pp.clearAll();
  }

  /**
   * Admin "Test connection" button on the ProPresenter settings page. Accepts
   * an optional override of host/port/password so the operator can verify
   * unsaved form values; anything missing falls back to the stored config.
   */
  @Post("test")
  @RequirePermissions(PERMISSIONS.PROPRESENTER_ADMIN)
  test(@Body() body: unknown) {
    const parsed = testBodySchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const rawPort = parsed.data.port;
    const port =
      typeof rawPort === "number"
        ? rawPort
        : typeof rawPort === "string" && rawPort.trim() !== ""
          ? parseInt(rawPort, 10)
          : undefined;
    return this.pp.testConnection({
      host: parsed.data.host,
      port: typeof port === "number" && Number.isFinite(port) ? port : undefined,
      password: parsed.data.password,
    });
  }
}
