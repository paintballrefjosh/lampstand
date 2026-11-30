import { describe, expect, it } from "vitest";
import { diskBytesFrom, memBytesFrom } from "./infra-bytes";

describe("memBytesFrom", () => {
  it("reads a raw sample's memory object", () => {
    expect(memBytesFrom({ memory: { usedBytes: 4, totalBytes: 8, usedPct: 50 } })).toEqual({ used: 4, total: 8 });
  });

  it("reads the averages of a rollup point", () => {
    const m = { memUsedBytes: { min: 1, avg: 3, max: 5 }, memTotalBytes: { min: 8, avg: 8, max: 8 } };
    expect(memBytesFrom(m)).toEqual({ used: 3, total: 8 });
  });

  it("returns null for rows written before bytes were recorded", () => {
    expect(memBytesFrom({ memPct: { avg: 40 } })).toBeNull();
    expect(memBytesFrom(null)).toBeNull();
    expect(memBytesFrom(undefined)).toBeNull();
  });

  it("returns null when only one side of a rollup pair has a value", () => {
    expect(memBytesFrom({ memUsedBytes: { avg: 3 }, memTotalBytes: { avg: null } })).toBeNull();
  });

  it("ignores strings, which pg may return for bigint values", () => {
    expect(memBytesFrom({ memory: { usedBytes: "4", totalBytes: "8" } })).toBeNull();
  });
});

describe("diskBytesFrom", () => {
  it("reads the busiest filesystem of a raw sample with its mount", () => {
    expect(diskBytesFrom({ busiestFs: { mount: "/", usedBytes: 30, totalBytes: 100, pct: 30 } })).toEqual({
      used: 30,
      total: 100,
      mount: "/",
    });
  });

  it("reads a rollup point's averages with the mount it recorded", () => {
    const m = {
      diskUsedBytes: { min: 10, avg: 20, max: 30 },
      diskTotalBytes: { min: 100, avg: 100, max: 100 },
      diskMount: "/srv",
    };
    expect(diskBytesFrom(m)).toEqual({ used: 20, total: 100, mount: "/srv" });
  });

  it("keeps the figures with a null mount when the rollup has none", () => {
    expect(diskBytesFrom({ diskUsedBytes: { avg: 1 }, diskTotalBytes: { avg: 2 }, diskMount: null })).toEqual({
      used: 1,
      total: 2,
      mount: null,
    });
  });

  it("returns null for old rows that only hold a percentage", () => {
    expect(diskBytesFrom({ diskPctMax: { avg: 50 } })).toBeNull();
  });
});
