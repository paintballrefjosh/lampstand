import { Body, Controller, Delete, Get, Put, BadRequestException } from "@nestjs/common";
import { dashboardLayoutSchema, hostLayoutSchema, TILE_CATALOGUE, updateDashboardPrefsSchema } from "@lampstand/shared";
import { CurrentUser, type AuthenticatedUser } from "../auth/current-user.decorator";
import { DashboardService } from "./dashboard.service";
import { Audited, SkipAudit } from "../audit/audit.decorator";

@Controller("dashboard")
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  /** Static — anyone signed in can list tiles available to add. */
  @Get("tiles")
  catalogue() {
    return TILE_CATALOGUE;
  }

  @Get("layout")
  async getLayout(@CurrentUser() user: AuthenticatedUser) {
    return { layout: await this.dashboard.getLayout(user.id) };
  }

  // Layout saves fire on every drag/resize — auditing would flood without
  // adding any meaningful signal. The user is editing their own preference.
  @Put("layout")
  @SkipAudit()
  async saveLayout(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown) {
    const parsed = dashboardLayoutSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    await this.dashboard.saveLayout(user.id, parsed.data.layout);
    return { ok: true };
  }

  @Get("prefs")
  async getPrefs(@CurrentUser() user: AuthenticatedUser) {
    return this.dashboard.getPrefs(user.id, user.permissions);
  }

  /** The response carries `id` (the user id) so the audit row's resource id is the user. */
  @Put("prefs")
  @Audited({ action: "dashboard.prefs.update", resourceType: "dashboard_prefs", captureAfter: false })
  async updatePrefs(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown) {
    const parsed = updateDashboardPrefsSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const view = await this.dashboard.updatePrefs(user.id, user.permissions, parsed.data);
    return { id: user.id, ...view };
  }

  @Delete("layout")
  @SkipAudit()
  async reset(@CurrentUser() user: AuthenticatedUser) {
    await this.dashboard.reset(user.id);
    return { ok: true };
  }

  /** How this person arranged the cards on a host's detail page (the same for every host). */
  @Get("host-layout")
  async getHostLayout(@CurrentUser() user: AuthenticatedUser) {
    return this.dashboard.getHostLayout(user.id);
  }

  // Saved on every move or resize: personal UI state, like the home layout, so it is not audited.
  @Put("host-layout")
  @SkipAudit()
  async saveHostLayout(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown) {
    const parsed = hostLayoutSchema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    return this.dashboard.saveHostLayout(user.id, parsed.data);
  }

  @Delete("host-layout")
  @SkipAudit()
  async resetHostLayout(@CurrentUser() user: AuthenticatedUser) {
    await this.dashboard.resetHostLayout(user.id);
    return { ok: true };
  }
}
