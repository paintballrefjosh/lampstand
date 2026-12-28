import { describe, expect, it } from "vitest";
import { nextScheduleStart, parseMonitorSchedule, signageUpdateNotice, type SignageUpdateNoticeInput } from "@lampstand/shared";

const base: SignageUpdateNoticeInput = {
  status: "active",
  enabled: true,
  hostKeyMismatch: false,
  online: true,
  agentVersion: "1.2.0",
  agentOutOfDate: false,
  osUpdatesPending: 0,
  osUpdatesAutomatic: true,
};

describe("signageUpdateNotice", () => {
  it("says nothing for a Pi with nothing waiting", () => {
    expect(signageUpdateNotice(base)).toBeNull();
  });
  it("names an agent update", () => {
    expect(signageUpdateNotice({ ...base, agentOutOfDate: true })).toBe("an agent update waiting");
  });
  it("leaves OS updates to a Pi that installs them itself", () => {
    expect(signageUpdateNotice({ ...base, osUpdatesPending: 4 })).toBeNull();
  });
  it("names OS updates when automatic updates are off, and counts the Pi once however many there are", () => {
    expect(signageUpdateNotice({ ...base, osUpdatesPending: 4, osUpdatesAutomatic: false })).toBe("4 OS updates waiting");
    expect(signageUpdateNotice({ ...base, osUpdatesPending: 1, osUpdatesAutomatic: false, agentOutOfDate: true })).toBe("an agent update and 1 OS update waiting");
  });
  it("ignores a Pi that is offline, disabled, not set up or has a changed host key", () => {
    const waiting = { ...base, agentOutOfDate: true };
    expect(signageUpdateNotice({ ...waiting, online: false })).toBeNull();
    expect(signageUpdateNotice({ ...waiting, enabled: false })).toBeNull();
    expect(signageUpdateNotice({ ...waiting, status: "failed" })).toBeNull();
    expect(signageUpdateNotice({ ...waiting, hostKeyMismatch: true })).toBeNull();
  });
});

describe("nextScheduleStart", () => {
  const windows = parseMonitorSchedule("Tue 02:00-04:00");
  it("finds the next window on the site's clock", () => {
    // Sunday 2026-12-06 12:00 UTC is 07:00 in New York; the next Tuesday window opens in 1 day 19 hours.
    const next = nextScheduleStart(windows, new Date("2026-12-06T12:00:00Z"), "America/New_York");
    expect(next).toMatchObject({ now: false, day: "Tue", time: "02:00", minutesAway: 19 * 60 + 1440 });
  });
  it("says now while a window is open", () => {
    expect(nextScheduleStart(windows, new Date("2026-12-08T08:00:00Z"), "America/New_York")).toEqual({ now: true });
  });
  it("wraps past the end of the week", () => {
    const next = nextScheduleStart(windows, new Date("2026-12-08T10:00:00Z"), "America/New_York");
    expect(next).toMatchObject({ now: false, day: "Tue", time: "02:00" });
    expect((next as { minutesAway: number }).minutesAway).toBeGreaterThan(6 * 1440);
  });
  it("has nothing to say for no windows", () => {
    expect(nextScheduleStart([], new Date(), "UTC")).toBeNull();
  });
});

import { floorImagesDiffer, manifestScheduled, freePlacement, nudgePlacement, saveFloorPlacementsSchema } from "@lampstand/shared";

describe("signage floor plan helpers", () => {
  it("moves a screen by the arrow keys and keeps it on the picture", () => {
    expect(nudgePlacement({ x: 0.5, y: 0.5 }, 1, 0)).toEqual({ x: 0.51, y: 0.5 });
    expect(nudgePlacement({ x: 0.5, y: 0.5 }, 0, -1, 0.05)).toEqual({ x: 0.5, y: 0.45 });
    expect(nudgePlacement({ x: 0.995, y: 0.002 }, 1, -1)).toEqual({ x: 1, y: 0 });
  });
  it("puts a new screen on the middle, and the next ones beside it, never on top of another", () => {
    const placed: Array<{ x: number; y: number }> = [];
    for (let i = 0; i < 21; i++) placed.push(freePlacement(placed));
    expect(placed[0]).toEqual({ x: 0.5, y: 0.5 });
    expect(placed[1]).toEqual({ x: 0.5, y: 0.62 });
    expect(new Set(placed.map((p) => `${p.x},${p.y}`)).size).toBe(21);
    expect(placed.every((p) => p.x > 0 && p.x < 1 && p.y > 0 && p.y < 1)).toBe(true);
    expect(freePlacement(placed)).toEqual({ x: 0.5, y: 0.5 });
    expect(freePlacement([{ x: 0.52, y: 0.47 }])).toEqual({ x: 0.5, y: 0.62 });
  });
  it("refuses a place outside the picture", () => {
    const id = "00000000-0000-4000-8000-000000000001";
    expect(saveFloorPlacementsSchema.safeParse({ placements: [{ screenId: id, x: 1.2, y: 0.3 }] }).success).toBe(false);
    expect(saveFloorPlacementsSchema.safeParse({ placements: [{ screenId: id, x: 0.2, y: 0.3 }] }).success).toBe(true);
  });
});

describe("floorImagesDiffer", () => {
  const pic = (width: number, height: number) => ({ width, height, version: "v" });

  it("compares the shapes, not the sizes", () => {
    expect(floorImagesDiffer(pic(2000, 1000), pic(1000, 500))).toBe(false);
    expect(floorImagesDiffer(pic(2000, 1000), pic(2000, 1008))).toBe(false);
    expect(floorImagesDiffer(pic(2000, 1000), pic(2000, 1500))).toBe(true);
  });
});

describe("manifestScheduled", () => {
  const entry = (start: string, end: string, source: string) => ({ start: `2026-12-28T${start}:00.000Z`, end: `2026-12-28T${end}:00.000Z`, playlist: "p~1", source });
  const m = { timeline: [entry("00:00", "09:00", "fallback"), entry("09:00", "10:00", "schedule:a"), entry("10:00", "11:00", "schedule:a"), entry("11:00", "23:00", "fallback")] };
  const at = (time: string) => manifestScheduled(m, new Date(`2026-12-28T${time}:00.000Z`));

  it("names the entry to come, then the one running, followed to its real end", () => {
    expect(at("08:00")).toMatchObject({ active: false, source: "schedule:a", start: "2026-12-28T09:00:00.000Z" });
    expect(at("09:30")).toMatchObject({ active: true, end: "2026-12-28T11:00:00.000Z" });
    expect(at("12:00")).toBeNull();
  });
});
