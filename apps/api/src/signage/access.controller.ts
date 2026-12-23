import { Body, Controller, Get, Param, ParseUUIDPipe, Put } from "@nestjs/common";
import { PERMISSIONS, setSignageAreasSchema } from "@lampstand/shared";
import { RequirePermissions } from "../auth/permissions.decorator";
import { CurrentUser, type AuthenticatedUser } from "../auth/current-user.decorator";
import { SessionOnly } from "../auth/session-only.decorator";
import { Audited } from "../audit/audit.decorator";
import { SignageAccess } from "./access.service";
import { parse } from "./signage.controller";

/** Which screens and folders each view-only group may change (docs/signage.md "Editing only some screens"). */
@Controller("signage/access")
export class SignageAccessController {
  constructor(private readonly access: SignageAccess) {}

  /** What the person asking may change: the pages draw their buttons from it. */
  @Get("me")
  @RequirePermissions(PERMISSIONS.SIGNAGE_READ_ANY)
  me(@CurrentUser() user: AuthenticatedUser) {
    return this.access.scope(user);
  }

  @Get()
  @RequirePermissions(PERMISSIONS.SIGNAGE_ADMIN)
  list() {
    return this.access.list();
  }

  /** Session only: a leaked API token must not hand a group rights that outlive it. */
  @Put(":groupId")
  @SessionOnly()
  @RequirePermissions(PERMISSIONS.SIGNAGE_ADMIN)
  @Audited({ action: "signage.access.set", resourceType: "group", resourceIdFromParams: (p) => p.groupId ?? null })
  set(@Param("groupId", ParseUUIDPipe) groupId: string, @Body() body: unknown) {
    return this.access.set(groupId, parse(setSignageAreasSchema, body).areas);
  }
}
