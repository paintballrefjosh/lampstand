import { BadRequestException, Body, Controller, Delete, Get, Param, ParseIntPipe, ParseUUIDPipe, Patch, Post, Query, Res } from "@nestjs/common";
import type { FastifyReply } from "fastify";
import type { ZodError } from "zod";
import { PERMISSIONS, createProPresenterSchema, propresenterTriggerSchema, testProPresenterSchema, updateProPresenterSchema } from "@lampstand/shared";
import { RequirePermissions } from "../auth/permissions.decorator";
import { OperationalOnly } from "../auth/operational-only.decorator";
import { Audited } from "../audit/audit.decorator";
import { CurrentUser, type AuthenticatedUser } from "../auth/current-user.decorator";
import type { ProPresenterMachine } from "./propresenter-machine";
import { PropresenterService } from "./propresenter.service";

/** `?propresenter=<id>`: which computer. It may be left out only while one is set up (PropresenterService.pick). */
const Which = () => Query("propresenter", new ParseUUIDPipe({ optional: true }));

function parse<T>(schema: { safeParse(v: unknown): { success: true; data: T } | { success: false; error: ZodError } }, body: unknown): T {
  const r = schema.safeParse(body ?? {});
  if (!r.success) throw new BadRequestException(r.error.issues.map((i) => i.message).join("; "));
  return r.data;
}

const NOWHERE = { configured: false, reachable: false } as const;

@Controller("propresenter")
export class PropresenterController {
  constructor(private readonly pp: PropresenterService) {}

  /** Every ProPresenter computer. Everyone with access sees all of them; the addresses are for admins. */
  @Get("machines")
  @RequirePermissions(PERMISSIONS.PROPRESENTER_READ_ANY)
  machines(@CurrentUser() user: AuthenticatedUser) {
    return this.pp.list(user.permissions.includes(PERMISSIONS.PROPRESENTER_ADMIN));
  }

  @Post("machines")
  @RequirePermissions(PERMISSIONS.PROPRESENTER_ADMIN)
  @Audited({ action: "propresenter.create", resourceType: "propresenter" })
  create(@Body() body: unknown) {
    return this.pp.create(parse(createProPresenterSchema, body));
  }

  @Patch("machines/:id")
  @RequirePermissions(PERMISSIONS.PROPRESENTER_ADMIN)
  @Audited({ action: "propresenter.update", resourceType: "propresenter", resourceIdFromParams: (p) => p.id ?? null })
  update(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.pp.update(id, parse(updateProPresenterSchema, body));
  }

  @Delete("machines/:id")
  @RequirePermissions(PERMISSIONS.PROPRESENTER_ADMIN)
  @Audited({ action: "propresenter.delete", resourceType: "propresenter", resourceIdFromParams: (p) => p.id ?? null })
  remove(@Param("id", ParseUUIDPipe) id: string) {
    return this.pp.remove(id);
  }

  @Get("health")
  @RequirePermissions(PERMISSIONS.PROPRESENTER_READ_ANY)
  health() {
    return this.pp.health();
  }

  @Get("status")
  @RequirePermissions(PERMISSIONS.PROPRESENTER_READ_ANY)
  async status(@Which() which?: string) {
    const m = await this.pp.pick(which);
    return m ? { propresenter: m.name, ...(await m.machine.status()) } : { propresenter: null, slide: null, presentation: null };
  }

  @Get("position")
  @RequirePermissions(PERMISSIONS.PROPRESENTER_READ_ANY)
  async position(@Which() which?: string) {
    const m = await this.pp.pick(which);
    return m ? m.machine.position() : { ...NOWHERE, error: null, presentationUuid: null, index: null, totalCues: null };
  }

  @Get("deck")
  @RequirePermissions(PERMISSIONS.PROPRESENTER_READ_ANY)
  async deck(@Which() which?: string) {
    return { deck: await (await this.pp.require(which)).machine.deck() };
  }

  /** The playlist picker: every playlist, folders nested. Read only. */
  @Get("playlists")
  @RequirePermissions(PERMISSIONS.PROPRESENTER_READ_ANY)
  async playlists(@Which() which?: string) {
    return { playlists: await (await this.pp.require(which)).machine.playlists() };
  }

  /** Which playlist and item is playing now (polled by the playlist view). */
  @Get("playlists/active")
  @RequirePermissions(PERMISSIONS.PROPRESENTER_READ_ANY)
  async activePlaylist(@Which() which?: string) {
    const m = await this.pp.pick(which);
    return m ? m.machine.activePlaylist() : { ...NOWHERE, playlistUuid: null, itemUuid: null, itemIndex: null };
  }

  @Get("playlists/:uuid")
  @RequirePermissions(PERMISSIONS.PROPRESENTER_READ_ANY)
  async playlist(@Param("uuid") uuid: string, @Which() which?: string) {
    return (await this.pp.require(which)).machine.playlist(uuid);
  }

  /** The slides of one presentation item, in the arrangement the item plays. For looking only. */
  @Get("playlists/:uuid/items/:index/deck")
  @RequirePermissions(PERMISSIONS.PROPRESENTER_READ_ANY)
  async itemDeck(@Param("uuid") uuid: string, @Param("index", ParseIntPipe) index: number, @Which() which?: string) {
    return { deck: await (await this.pp.require(which)).machine.playlistItemDeck(uuid, index) };
  }

  @Get("thumbnail/:uuid/:index")
  @RequirePermissions(PERMISSIONS.PROPRESENTER_READ_ANY)
  async thumbnail(@Param("uuid") uuid: string, @Param("index", ParseIntPipe) index: number, @Which() which: string | undefined, @Res() reply: FastifyReply) {
    const t = await (await this.pp.require(which)).machine.thumbnail(uuid, index);
    return reply.header("content-type", t.type).header("cache-control", "private, max-age=60").header("x-content-type-options", "nosniff").send(t.data);
  }

  /** Show one slide. */
  @Post("trigger")
  @OperationalOnly()
  @RequirePermissions(PERMISSIONS.PROPRESENTER_ADMIN)
  @Audited({ action: "propresenter.trigger", resourceType: "propresenter" })
  trigger(@Body() body: unknown, @Which() which?: string) {
    const cue = parse(propresenterTriggerSchema, body);
    return this.command(which, (m) => m.triggerCue(cue.uuid, cue.index, cue.version));
  }

  @Post("next")
  @OperationalOnly()
  @RequirePermissions(PERMISSIONS.PROPRESENTER_ADMIN)
  @Audited({ action: "propresenter.next", resourceType: "propresenter" })
  next(@Which() which?: string) {
    return this.command(which, (m) => m.next());
  }

  @Post("previous")
  @OperationalOnly()
  @RequirePermissions(PERMISSIONS.PROPRESENTER_ADMIN)
  @Audited({ action: "propresenter.previous", resourceType: "propresenter" })
  previous(@Which() which?: string) {
    return this.command(which, (m) => m.previous());
  }

  @Post("clear")
  @OperationalOnly()
  @RequirePermissions(PERMISSIONS.PROPRESENTER_ADMIN)
  @Audited({ action: "propresenter.clear", resourceType: "propresenter" })
  clear(@Which() which?: string) {
    return this.command(which, (m) => m.clearAll());
  }

  /** The answer names the computer, so the audit log says which one was told. */
  private async command(which: string | undefined, send: (m: ProPresenterMachine) => Promise<{ ok: true }>) {
    const m = await this.pp.require(which);
    return { ...(await send(m.machine)), id: m.id, name: m.name };
  }

  /** "Test connection" on the settings page, with what is in the form. */
  @Post("test")
  @RequirePermissions(PERMISSIONS.PROPRESENTER_ADMIN)
  test(@Body() body: unknown) {
    return this.pp.test(parse(testProPresenterSchema, body));
  }
}
