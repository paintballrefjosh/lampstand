import { describe, expect, it } from "vitest";
import { describeDiskForecast, forecastDiskFull, type DiskPoint } from "@lampstand/shared";

const DAY = 86_400_000;
const GB = 1e9;
const now = new Date("2026-12-07T12:00:00Z");

/** Hourly readings for `days` days ending now, `used(day)` bytes used. */
function history(days: number, used: (d: number) => number, total = 1000 * GB): DiskPoint[] {
  const out: DiskPoint[] = [];
  for (let h = days * 24; h >= 0; h--) {
    const t = now.getTime() - h * 3_600_000;
    out.push({ t, usedBytes: used(days - h / 24), totalBytes: total });
  }
  return out;
}

describe("forecastDiskFull", () => {
  it("says when a steadily growing disk will be full", () => {
    // 500 GB used, growing 12.5 GB a day, 1000 GB total: 40 days left.
    const f = forecastDiskFull(history(30, (d) => 125 * GB + d * 12.5 * GB), "/mnt/md0", now);
    expect(f.status).toBe("filling");
    expect(f.days).toBeCloseTo(40, 0);
    expect(f.fullOn).toBe("2027-01-16");
    expect(f.fit).toBeGreaterThan(0.99);
    expect(describeDiskForecast(f)).toBe("/mnt/md0 full in about 6 weeks");
  });
  it("needs about two days of readings", () => {
    expect(forecastDiskFull(history(1, (d) => d * GB), "/", now).status).toBe("not_enough_data");
    expect(forecastDiskFull([], null, now).status).toBe("not_enough_data");
  });
  it("calls a flat disk stable and an emptying one shrinking", () => {
    expect(forecastDiskFull(history(10, () => 400 * GB), "/", now).status).toBe("stable");
    expect(forecastDiskFull(history(10, (d) => 600 * GB - d * 5 * GB), "/", now).status).toBe("shrinking");
  });
  it("calls growth that would take over ten years stable", () => {
    const f = forecastDiskFull(history(30, (d) => 100 * GB + d * 0.1 * GB), "/", now);
    expect(f.status).toBe("stable");
  });
  it("reports a full disk, and a sawtooth as rough", () => {
    expect(forecastDiskFull(history(5, () => 1000 * GB), "/", now).status).toBe("full");
    const saw = forecastDiskFull(history(20, (d) => 300 * GB + (d % 2) * 150 * GB + d * 3 * GB), "/", now);
    expect(saw.status).toBe("filling");
    expect(saw.fit).toBeLessThan(0.5);
    expect(describeDiskForecast(saw)).toContain("rough");
  });
  it("ignores readings in any order", () => {
    const pts = history(10, (d) => 100 * GB + d * 20 * GB).reverse();
    expect(forecastDiskFull(pts, "/", now).status).toBe("filling");
    expect(DAY).toBe(86_400_000);
  });
});
