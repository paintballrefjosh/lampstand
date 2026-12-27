import { describe, expect, it } from "vitest";
import { ForbiddenException } from "@nestjs/common";
import { enforceTotpSetup, totpSetupRequired } from "../src/auth/totp-policy";
import { RealtimeGateway } from "../src/realtime/realtime.gateway";
import type { AuthenticatedUser } from "../src/auth/current-user.decorator";

const user = (groups: string[], totpEnabled = false) => ({ groups, totpEnabled, mustChangePassword: false }) as AuthenticatedUser;
const off = { requireAdmin: false, requireAll: false };
const admins = { requireAdmin: true, requireAll: false };
const all = { requireAdmin: false, requireAll: true };
const call = (u: AuthenticatedUser, flags: typeof off, method: string, url: string) => () => enforceTotpSetup(u, { method, url }, flags);

describe("required two-factor", () => {
  it("asks only the people the settings name, and only until they have it", () => {
    expect(totpSetupRequired(user(["admin"]), off)).toBe(false);
    expect(totpSetupRequired(user(["admin"]), admins)).toBe(true);
    expect(totpSetupRequired(user(["user"]), admins)).toBe(false);
    expect(totpSetupRequired(user(["user"]), all)).toBe(true);
    expect(totpSetupRequired(user(["admin"], true), { requireAdmin: true, requireAll: true })).toBe(false);
  });
  it("refuses reads as well as writes", () => {
    for (const [m, url] of [["GET", "/api/v1/tickets"], ["GET", "/api/v1/users?x=/me"], ["GET", "/api/v1/me/api-tokens"], ["HEAD", "/api/v1/wiki"], ["OPTIONS", "/api/v1/settings"], ["POST", "/api/v1/tickets"], ["PATCH", "/api/v1/me"], ["DELETE", "/api/v1/auth/totp"], ["DELETE", "/api/v1/me/sessions/other"]] as const) {
      expect(call(user(["admin"]), admins, m, url), `${m} ${url}`).toThrow(ForbiddenException);
    }
  });
  it("leaves open who they are, the setup itself and signing out", () => {
    for (const [m, url] of [["GET", "/api/v1/me"], ["GET", "/api/v1/me/?x=1"], ["GET", "/api/v1/auth/totp/status"], ["POST", "/api/v1/auth/totp/enroll"], ["POST", "/api/v1/auth/totp/confirm"], ["DELETE", "/api/v1/me/sessions/current"]] as const) {
      expect(call(user(["admin"]), admins, m, url), `${m} ${url}`).not.toThrow();
    }
    expect(call(user(["user"]), admins, "GET", "/api/v1/tickets")).not.toThrow();
  });
  it("does not stand in the way of a password that must be changed first", () => {
    const u = { ...user(["admin"]), mustChangePassword: true };
    expect(call(u, admins, "POST", "/api/v1/me/change-password")).not.toThrow();
    expect(call(user(["admin"]), admins, "POST", "/api/v1/me/change-password")).toThrow(ForbiddenException);
  });
  it("drops the live connection of someone who must set it up or must change a password", async () => {
    const run = async (u: AuthenticatedUser, requireAll: boolean) => {
      let dropped = false;
      const socket = { data: { userId: "u", sessionVersion: 0, sessionId: null }, rooms: new Set(), disconnect: () => (dropped = true), leave: () => undefined };
      const gw = new RealtimeGateway({} as never, { loadUserById: async () => ({ ...u, id: "u", sessionVersion: 0, revokedSessions: [], permissions: [] }) } as never, { touchPresence: () => undefined } as never, { get: async (k: string) => k === "auth.require_totp_all" && requireAll } as never);
      gw.server = { sockets: { sockets: new Map([["s", socket]]) } } as never;
      await gw.revalidateSockets();
      return dropped;
    };
    expect(await run(user(["user"]), false)).toBe(false);
    expect(await run(user(["user"]), true)).toBe(true);
    expect(await run(user(["user"], true), true)).toBe(false);
    expect(await run({ ...user(["user"]), mustChangePassword: true }, false)).toBe(true);
  });
});
