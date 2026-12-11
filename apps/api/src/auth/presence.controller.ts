import { Body, Controller, Post } from "@nestjs/common";
import { z } from "zod";
import { PERMISSIONS } from "@lampstand/shared";
import { SkipAudit } from "../audit/audit.decorator";
import { CurrentUser, type AuthenticatedUser } from "./current-user.decorator";
import { PresenceService } from "./presence.service";
import { SessionOnly } from "./session-only.decorator";

const beatBody = z.object({ active: z.boolean() });

/**
 * The page's heartbeat. `active: true` says the person used the page since the last beat; the answer is how many
 * people are online, for admins only (everyone else gets `online: null`, so the footer shows nothing).
 */
@Controller("presence")
export class PresenceController {
  constructor(private readonly presence: PresenceService) {}

  @Post()
  @SessionOnly()
  @SkipAudit()
  async beat(@CurrentUser() user: AuthenticatedUser, @Body() body: unknown): Promise<{ online: number | null }> {
    const parsed = beatBody.safeParse(body);
    if (parsed.success && parsed.data.active) await this.presence.markActive(user.id);
    return { online: user.permissions.includes(PERMISSIONS.USER_ADMIN) ? await this.presence.onlineCount() : null };
  }
}
