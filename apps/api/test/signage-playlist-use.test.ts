import { describe, expect, it } from "vitest";
import { signagePlaylistUses, signageScheduleHasFuture, type CompileSchedule } from "@lampstand/shared";

/** The Playlists page's three groups: scheduled now or later (or a fallback), only in the past, or nowhere. */
const TZ = "America/Chicago";
const NOW = new Date("2026-11-11T18:00:00Z"); // Wednesday noon in Chicago

type Entry = Parameters<typeof signagePlaylistUses>[0][number];
const weekly = (over: Partial<CompileSchedule> = {}): Entry => ({ playlistId: "p", enabled: true, kind: "weekly", startsAt: null, endsAt: null, daysOfWeek: [7], monthWeeks: null, startTime: "08:00", endTime: "12:30", startDate: null, endDate: null, ...over });
const once = (start: string, end: string, over: Partial<CompileSchedule> = {}) => weekly({ kind: "once", startsAt: new Date(start), endsAt: new Date(end), daysOfWeek: [], startTime: null, endTime: null, ...over });
const future = (e: Entry) => signageScheduleHasFuture(e, TZ, NOW);

describe("whether an entry is on now or later", () => {
  it("one-time entries go by the clock", () => {
    expect(future(once("2027-11-11T00:00:00Z", "2027-11-12T00:00:00Z"))).toBe(true);
    expect(future(once("2026-11-11T17:00:00Z", "2026-11-11T19:00:00Z"))).toBe(true);
    expect(future(once("2026-11-11T16:00:00Z", "2026-11-11T18:00:00Z"))).toBe(false);
  });

  it("repeating entries with no last day always come round again", () => {
    expect(future(weekly())).toBe(true);
    expect(future(weekly({ startDate: "2028-01-01" }))).toBe(true);
  });

  it("repeating entries end with their last window, not with their last day", () => {
    expect(future(weekly({ endDate: "2026-11-15" }))).toBe(true);
    // The last day is ahead, but no Sunday is left before it.
    expect(future(weekly({ endDate: "2026-11-14" }))).toBe(false);
    // Today is the last day: on until 12:30, over once it has ended.
    expect(future(weekly({ daysOfWeek: [3], endDate: "2026-11-11" }))).toBe(true);
    expect(future(weekly({ daysOfWeek: [3], endDate: "2026-11-11", endTime: "11:00" }))).toBe(false);
    // Far ahead, and one that runs past midnight on its last day.
    expect(future(weekly({ startDate: "2028-01-01", endDate: "2028-03-01" }))).toBe(true);
    expect(signageScheduleHasFuture(weekly({ daysOfWeek: [2], startTime: "22:00", endTime: "02:00", endDate: "2026-11-10" }), TZ, new Date("2026-11-11T07:00:00Z"))).toBe(true);
  });

  it("finds a monthly entry's next week however far round it is", () => {
    for (const w of [1, 2, 3, 4, -1]) for (let d = 1; d <= 7; d++) expect(future(weekly({ kind: "monthly", daysOfWeek: [d], monthWeeks: [w], endDate: "2027-12-31" }))).toBe(true);
  });
});

describe("a playlist's use", () => {
  const use = (entries: Entry[], fallbacks: string[] = []) => signagePlaylistUses(entries, fallbacks, TZ, NOW).get("p") ?? "unused";
  const over = once("2026-01-01T00:00:00Z", "2026-01-02T00:00:00Z");

  it("one entry with a future is enough, in any order", () => {
    expect(use([over, weekly()])).toBe("active");
    expect(use([weekly(), over])).toBe("active");
  });
  it("only finished or switched-off entries make it past", () => {
    expect(use([over])).toBe("past");
    expect(use([weekly({ enabled: false })])).toBe("past");
  });
  it("a screen's fallback is active, whatever its schedule says; nothing at all is unused", () => {
    expect(use([], ["p"])).toBe("active");
    expect(use([over], ["p"])).toBe("active");
    expect(use([])).toBe("unused");
    expect(use([weekly({ playlistId: "other" })])).toBe("unused");
  });
});
