import { Body, Controller, Get, Param, ParseUUIDPipe, Post } from "@nestjs/common";
import { PERMISSIONS, signageLiveAllSchema, signageLiveSwitchSchema } from "@lampstand/shared";
import { RequirePermissions } from "../auth/permissions.decorator";
import { OperationalOnly } from "../auth/operational-only.decorator";
import { Audited } from "../audit/audit.decorator";
import { parse } from "./signage.controller";
import { SignageLive } from "./live.service";
import { SignageAccess } from "./access.service";
import { CurrentUser, type AuthenticatedUser } from "../auth/current-user.decorator";

/**
 * Live feed switching. Switching is the moderator tier (the volunteers running a service), or an area
 * holder on their own screens, unlike the rest of TV control:
 * it can only move a TV between the two inputs an admin chose for the screen.
 */
@Controller("signage")
export class SignageLiveController {
  constructor(
    private readonly live: SignageLive,
    private readonly access: SignageAccess,
  ) {}

  /** The timers of every ProPresenter, for the screen form's list. */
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
  @RequirePermissions(PERMISSIONS.SIGNAGE_WRITE_AREA)
  @Audited({ action: "signage.screen.live", resourceType: "signage_screen", resourceIdFromParams: (p) => p.id ?? null })
  async switchScreen(@Param("id", ParseUUIDPipe) id: string, @Body() body: unknown, @CurrentUser() user: AuthenticatedUser) {
    await this.access.target(user, "screen", id);
    return this.live.switchScreen(id, parse(signageLiveSwitchSchema, body).target);
  }

  /** Every screen with a live feed (or one screen group's). */
  @Post("live")
  @OperationalOnly()
  @RequirePermissions(PERMISSIONS.SIGNAGE_WRITE_AREA)
  @Audited({ action: "signage.live_all", resourceType: "signage_screen" })
  async switchAll(@Body() body: unknown, @CurrentUser() user: AuthenticatedUser) {
    const p = parse(signageLiveAllSchema, body);
    await this.access.target(user, p.groupId ? "group" : "all", p.groupId);
    return this.live.switchAll(p.target, p.groupId);
  }
}
