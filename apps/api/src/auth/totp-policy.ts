import { ForbiddenException } from "@nestjs/common";
import { trimTrailingSlashes } from "@lampstand/shared";
import type { SettingsService } from "../settings/settings.service";
import type { AuthenticatedUser } from "./current-user.decorator";

export interface TotpFlags {
  requireAdmin: boolean;
  requireAll: boolean;
}

/** The two policy settings. Served from the settings cache, which every node drops when one of them changes. */
export async function loadTotpFlags(settings: Pick<SettingsService, "get">): Promise<TotpFlags> {
  const [admin, all] = await Promise.all([settings.get("auth.require_totp_admin"), settings.get("auth.require_totp_all")]);
  return { requireAdmin: admin === true, requireAll: all === true };
}

/** Whether this person must set up two-factor before using the site. Both settings are off by default. */
export function totpSetupRequired(user: Pick<AuthenticatedUser, "totpEnabled" | "groups">, flags: TotpFlags): boolean {
  if (user.totpEnabled) return false;
  return flags.requireAll || (flags.requireAdmin && user.groups.includes("admin"));
}

/** What is left open to someone who must set it up: who they are, setting it up, and ending their own session. */
const ALLOW: Array<{ method: string; path: string }> = [
  { method: "GET", path: "/me" },
  { method: "HEAD", path: "/me" },
  { method: "GET", path: "/auth/totp/status" },
  { method: "POST", path: "/auth/totp/enroll" },
  { method: "POST", path: "/auth/totp/confirm" },
  { method: "DELETE", path: "/me/sessions/current" },
];

/**
 * Refuses everything else, reads included: until 2026-12-27 reads passed, so someone with only a stolen password could read all
 * the account can see, which is what the second factor is there to stop.
 */
export function enforceTotpSetup(user: AuthenticatedUser, req: { method?: string; url?: string }, flags: TotpFlags): void {
  if (!totpSetupRequired(user, flags)) return;
  // A new password comes first, and SessionGuard has already refused such a person everything but that: refusing it here as well
  // left them no way forward.
  if (user.mustChangePassword) return;
  const method = (req.method || "GET").toUpperCase();
  const path = trimTrailingSlashes(((req.url || "/").split("?")[0] || "").replace(/^\/api\/v\d+/, "")) || "/";
  if (ALLOW.some((a) => a.method === method && a.path === path)) return;
  throw new ForbiddenException("Two-factor setup required");
}
