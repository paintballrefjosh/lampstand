import { BadRequestException, Body, Controller, Get, Post } from "@nestjs/common";
import type { z } from "zod";
import { PERMISSIONS, rollbackUpgradeSchema, startUpgradeSchema } from "@lampstand/shared";
import { Audited } from "../audit/audit.decorator";
import { CurrentUser, type AuthenticatedUser } from "../auth/current-user.decorator";
import { RequirePermissions } from "../auth/permissions.decorator";
import { SessionOnly } from "../auth/session-only.decorator";
import { UpgradeService } from "./upgrade.service";

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body ?? {});
  if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
  return parsed.data;
}

/** Starting an upgrade from the web. site:admin, in a browser, with the password or code typed again. */
@Controller("admin/updates")
@RequirePermissions(PERMISSIONS.SITE_ADMIN)
@SessionOnly()
export class UpgradeController {
  constructor(private readonly upgrades: UpgradeService) {}

  @Get("upgrade")
  status(@CurrentUser() user: AuthenticatedUser) {
    return this.upgrades.status(user);
  }

  @Post("start")
  @Audited({ action: "system.upgrade_start", resourceType: "system" })
  start(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown) {
    return this.upgrades.start(user, parse(startUpgradeSchema, body));
  }

  @Post("rollback")
  @Audited({ action: "system.upgrade_rollback", resourceType: "system" })
  rollback(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown) {
    return this.upgrades.rollback(user, parse(rollbackUpgradeSchema, body));
  }

  @Post("cancel")
  @Audited({ action: "system.upgrade_cancel", resourceType: "system" })
  cancel(@CurrentUser() user: AuthenticatedUser) {
    return this.upgrades.cancel(user);
  }
}
