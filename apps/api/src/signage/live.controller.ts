import { Body, Controller, Get, Param, ParseUUIDPipe, Post } from "@nestjs/common";
import { PERMISSIONS, signageLiveAllSchema, signageLiveSwitchSchema } from "@lampstand/shared";
import { RequirePermissions } from "../auth/permissions.decorator";
import { OperationalOnly } from "../auth/operational-only.decorator";
import { Audited } from "../audit/audit.decorator";
import { parse } from "./signage.controller";
import { SignageLive } from "./live.service";

/**
 * Live feed switching. Switching is the moderator tier (the volunteers running a service), unlike the rest of TV control:
 * it can only move a TV between the two inputs an admin chose for the screen.
 */
@Controller("signage")
export class SignageLiveController {
  constructor(private readonly live: SignageLive) {}

  /** ProPresenter's timers, for the screen form's list. */
  @Get("live/timers")
  @RequirePermissions(PERMISSIONS.SIGNAGE_ADMIN)
  timers() {
    return this.live.timers();
  }

  @Get("screens/:id/live")
  @RequirePermissions(PERMISSIONS.SIGNAGE_READ_ANY)
  status(@Param("id", ParseUUIDPipe) id: string) {
    return this.live.status(id);
  }

  @Post("screens/:id/live")
  @OperationalOnly()
  @RequirePermissions(PERMISSIONS.SIGNAGE_WRITE_ANY)
  @Audited({ action: "signage.screen.live", resourceType: "signage_screen", resourceIdFromParams: (p) => p.id ?? null })
  switchScreen(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.live.switchScreen(id, parse(signageLiveSwitchSchema, body).target);
  }

  /** Every screen with a live feed (or one screen group's). */
  @Post("live")
  @OperationalOnly()
  @RequirePermissions(PERMISSIONS.SIGNAGE_WRITE_ANY)
  @Audited({ action: "signage.live_all", resourceType: "signage_screen" })
  switchAll(@Body() body: unknown) {
    const p = parse(signageLiveAllSchema, body);
    return this.live.switchAll(p.target, p.groupId);
  }
}
