import { describe, expect, it, vi } from "vitest";
import { NavAlertRegistry } from "../src/nav-alerts/nav-alert-registry";
import type { NavAlertSource } from "../src/nav-alerts/nav-alerts.types";

const source = (collect: NavAlertSource["collect"]): NavAlertSource => ({ key: "demo", href: "/demo", permission: "demo:read", collect });

describe("NavAlertRegistry", () => {
  it("puts the source key in front of each alert id", async () => {
    const registry = new NavAlertRegistry();
    const s = source(async () => [{ id: "a", severity: "warning", text: "x", dismissible: true }]);
    registry.register(s);
    expect((await registry.read(s))?.[0]?.id).toBe("demo:a");
  });

  it("refuses two sources with one key", () => {
    const registry = new NavAlertRegistry();
    registry.register(source(async () => []));
    expect(() => registry.register(source(async () => []))).toThrow(/twice/);
  });

  it("reuses an answer until it is stale, then fetches a new one for that reader", async () => {
    vi.useFakeTimers();
    try {
      const registry = new NavAlertRegistry();
      let n = 0;
      const s = source(async () => [{ id: String(++n), severity: "critical", text: "x", dismissible: false }]);
      registry.register(s);
      expect((await registry.read(s))?.[0]?.id).toBe("demo:1");
      expect((await registry.read(s))?.[0]?.id).toBe("demo:1");
      vi.advanceTimersByTime(6_000);
      expect((await registry.read(s))?.[0]?.id).toBe("demo:2");
    } finally {
      vi.useRealTimers();
    }
  });

  it("answers with the old one when the new one is slow", async () => {
    vi.useFakeTimers();
    try {
      const registry = new NavAlertRegistry();
      let n = 0;
      const s = source(async () => {
        if (++n > 1) await new Promise((r) => setTimeout(r, 3_000));
        return [{ id: String(n), severity: "critical", text: "x", dismissible: false }];
      });
      registry.register(s);
      expect((await registry.read(s))?.[0]?.id).toBe("demo:1");
      vi.advanceTimersByTime(6_000);
      const slow = registry.read(s);
      await vi.advanceTimersByTimeAsync(1_000);
      expect((await slow)?.[0]?.id).toBe("demo:1");
      await vi.advanceTimersByTimeAsync(2_000);
      expect((await registry.read(s))?.[0]?.id).toBe("demo:2");
    } finally {
      vi.useRealTimers();
    }
  });

  it("answers null while a source has never answered", async () => {
    const registry = new NavAlertRegistry();
    const bad = source(async () => {
      throw new Error("down");
    });
    registry.register(bad);
    expect(await registry.read(bad)).toBeNull();
  });
});
