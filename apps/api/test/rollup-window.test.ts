import { describe, expect, it } from "vitest";
import { RollupProgress, rollupSince } from "../src/retention/rollup-window";

describe("rollupSince", () => {
  const now = Date.parse("2026-12-04T22:59:30Z");
  it("starts at the beginning of the bucket the lookback falls in", () => {
    expect(rollupSince(3600, 2 * 3_600_000, now).toISOString()).toBe("2026-12-04T20:00:00.000Z");
    expect(rollupSince(300, 15 * 60_000, now).toISOString()).toBe("2026-12-04T22:40:00.000Z");
  });
});

describe("RollupProgress", () => {
  const start = Date.parse("2026-12-04T10:20:00Z");
  const min = 60_000;
  const read = async (p: RollupProgress, now: number, fail = false) => {
    let from = "";
    await p.run(3600, 2 * 60 * min, async (since) => {
      from = since.toISOString().slice(11, 16);
      if (fail) throw new Error("database away");
    }, now).catch(() => undefined);
    return from;
  };

  it("reads the whole lookback first, then only what can have changed", async () => {
    const p = new RollupProgress();
    expect(await read(p, start)).toBe("08:00");
    expect(await read(p, start + 5 * min)).toBe("10:00");
    // Across the hour: the hour that ended gets its last samples, late ones included.
    expect(await read(p, start + 40 * min)).toBe("10:00");
    expect(await read(p, start + 41 * min)).toBe("10:00"); // last run 11:00, minus the two minutes a sample may be late
    expect(await read(p, start + 46 * min)).toBe("10:00"); // last run 11:01, so 10:59 may still be late
    expect(await read(p, start + 51 * min)).toBe("11:00");
  });

  it("covers what a failed run missed", async () => {
    const p = new RollupProgress();
    await read(p, start);
    expect(await read(p, start + 39 * min)).toBe("10:00"); // 10:59
    expect(await read(p, start + 44 * min, true)).toBe("10:00"); // 11:04, fails
    expect(await read(p, start + 49 * min)).toBe("10:00"); // so 10:59 on is still to do
    expect(await read(p, start + 54 * min)).toBe("11:00");
  });

  it("reads the whole lookback again every hour, and after a gap or a clock set back", async () => {
    const p = new RollupProgress();
    await read(p, start);
    expect(await read(p, start + 55 * min)).toBe("10:00");
    expect(await read(p, start + 60 * min)).toBe("09:00");
    expect(await read(p, start + 30 * min)).toBe("08:00");
    expect(await read(p, start + 10 * 60 * min)).toBe("18:00");
  });

  it("keeps bucket sizes apart", async () => {
    const p = new RollupProgress();
    await read(p, start);
    let from = 0;
    await p.run(300, 15 * min, async (since) => void (from = since.getTime()), start + min);
    expect(from).toBe(start - 15 * min);
  });
});
