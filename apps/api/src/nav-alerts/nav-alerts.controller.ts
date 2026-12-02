import { BadRequestException, Body, Controller, Get, Post } from "@nestjs/common";
import { z } from "zod";
import { Audited } from "../audit/audit.decorator";
import { CurrentUser, type AuthenticatedUser } from "../auth/current-user.decorator";
import { NavAlertsService } from "./nav-alerts.service";

const idBody = z.object({ id: z.string().min(1).max(300) });

/** The top-bar menu's alerts. Any signed-in person may ask: the answer holds only the pages their permissions let them read. */
@Controller("nav-alerts")
export class NavAlertsController {
  constructor(private readonly alerts: NavAlertsService) {}

  @Get()
  list(@CurrentUser() user: AuthenticatedUser) {
    return this.alerts.forUser(user);
  }

  @Post("dismiss")
  @Audited({ action: "nav_alert.dismiss", resourceType: "nav_alert" })
  dismiss(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown) {
    const parsed = idBody.safeParse(body);
    if (!parsed.success) throw new BadRequestException("An alert id is needed");
    return this.alerts.dismiss(user, parsed.data.id);
  }

  @Post("restore")
  @Audited({ action: "nav_alert.restore", resourceType: "nav_alert" })
  restore(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown) {
    const parsed = idBody.safeParse(body);
    if (!parsed.success) throw new BadRequestException("An alert id is needed");
    return this.alerts.restore(user, parsed.data.id);
  }
}
