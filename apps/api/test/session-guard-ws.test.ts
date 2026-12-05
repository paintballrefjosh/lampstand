import { describe, expect, it } from "vitest";
import type { ExecutionContext } from "@nestjs/common";
import { SessionGuard } from "../src/auth/session.guard";

describe("SessionGuard on a WebSocket message", () => {
  it("lets it through: the gateway authenticates the handshake, and there is no HTTP request here", async () => {
    const guard = new SessionGuard({} as never, {} as never, {} as never, {} as never);
    const ctx = { getType: () => "ws" } as unknown as ExecutionContext;
    await expect(guard.canActivate(ctx)).resolves.toBe(true);
  });
});
