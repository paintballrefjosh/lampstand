import { describe, expect, it } from "vitest";
import { rollupSince } from "../src/retention/rollup-window";

describe("rollupSince", () => {
  const now = Date.parse("2026-12-04T22:59:30Z");
  it("starts at the beginning of the bucket the lookback falls in", () => {
    expect(rollupSince(3600, 2 * 3_600_000, now).toISOString()).toBe("2026-12-04T20:00:00.000Z");
    expect(rollupSince(300, 15 * 60_000, now).toISOString()).toBe("2026-12-04T22:40:00.000Z");
  });
});
