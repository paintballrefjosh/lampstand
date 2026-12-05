import { Controller, Get, Post } from "@nestjs/common";
import { PERMISSIONS } from "@lampstand/shared";
import { RequirePermissions } from "../auth/permissions.decorator";
import { Audited } from "../audit/audit.decorator";
import { UpdatesService } from "./updates.service";

/** The admin Updates page: the version on master and what changed. site:admin. */
@Controller("admin/updates")
@RequirePermissions(PERMISSIONS.SITE_ADMIN)
export class UpdatesController {
  constructor(private readonly updates: UpdatesService) {}

  @Get()
  status() {
    return this.updates.status();
  }

  /** Ask the repository now. The periodic job sends any notification, within a minute. */
  @Post("check")
  @Audited({ action: "system.update_check", resourceType: "system" })
  async check() {
    return this.updates.check();
  }
}
