import { describe, expect, it } from "vitest";
import { createSignageScheduleSchema, resolveScheduleItems, scheduleItemsSummary, signageScheduleProblem, updateSignageScheduleSchema } from "@lampstand/shared";

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const P1 = "00000000-0000-4000-8000-0000000000a1";
const P2 = "00000000-0000-4000-8000-0000000000a2";
const weekly = { name: "Sunday morning", kind: "weekly", daysOfWeek: [7], startTime: "08:00", endTime: "12:30" };

describe("schedule entry items", () => {
  it("takes several screen and playlist pairs", () => {
    const v = createSignageScheduleSchema.parse({ ...weekly, items: [{ targetType: "screen", targetId: A, playlistId: P1 }, { targetType: "group", targetId: B, playlistId: P2 }] });
    expect(v.items).toHaveLength(2);
    expect(v.items[1]).toEqual({ targetType: "group", targetId: B, playlistId: P2 });
  });

  it("takes the one-item short form as one item (an older caller keeps working)", () => {
    const v = createSignageScheduleSchema.parse({ ...weekly, targetType: "all", playlistId: P1 });
    expect(v.items).toEqual([{ targetType: "all", targetId: null, playlistId: P1 }]);
    expect("targetType" in v).toBe(false);
  });

  it("refuses an entry with no items, both forms together, a bad target and the same target twice", () => {
    expect(createSignageScheduleSchema.safeParse({ ...weekly }).success).toBe(false);
    expect(createSignageScheduleSchema.safeParse({ ...weekly, items: [] }).success).toBe(false);
    expect(createSignageScheduleSchema.safeParse({ ...weekly, items: [{ targetType: "all", targetId: null, playlistId: P1 }], targetType: "all", playlistId: P1 }).success).toBe(false);
    expect(createSignageScheduleSchema.safeParse({ ...weekly, items: [{ targetType: "screen", targetId: null, playlistId: P1 }] }).success).toBe(false);
    const twice = createSignageScheduleSchema.safeParse({ ...weekly, items: [{ targetType: "screen", targetId: A, playlistId: P1 }, { targetType: "screen", targetId: A, playlistId: P2 }] });
    expect(twice.success).toBe(false);
    expect(JSON.stringify(twice.error?.issues)).toContain("listed twice");
  });

  it("limits how many", () => {
    const many = Array.from({ length: 61 }, (_, i) => ({ targetType: "screen", targetId: `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`, playlistId: P1 }));
    expect(createSignageScheduleSchema.safeParse({ ...weekly, items: many }).success).toBe(false);
  });

  it("an update may send items, and a partial one leaves them out", () => {
    expect(updateSignageScheduleSchema.parse({ priority: 4 })).toEqual({ priority: 4 });
    expect(updateSignageScheduleSchema.parse({ items: [{ targetType: "all", playlistId: P1 }] }).items).toEqual([{ targetType: "all", targetId: null, playlistId: P1 }]);
  });

  it("judges items in signageScheduleProblem", () => {
    const rule = { kind: "weekly" as const, startsAt: null, endsAt: null, daysOfWeek: [7], monthWeeks: null, startTime: "08:00", endTime: "12:00", startDate: null, endDate: null };
    expect(signageScheduleProblem({ ...rule, items: [{ targetType: "all", targetId: null, playlistId: P1 }] })).toBeNull();
    expect(signageScheduleProblem({ ...rule, items: [{ targetType: "all", targetId: A, playlistId: P1 }] })).not.toBeNull();
  });

  it("resolves and summarizes", () => {
    expect(resolveScheduleItems({ targetType: "screen", playlistId: P1 })).toMatch(/Pick|screen/);
    expect(scheduleItemsSummary([{ targetName: "Lobby TV #1" }])).toBe("Lobby TV #1");
    expect(scheduleItemsSummary([{ targetName: "Lobby TV #1" }, { targetName: "B" }, { targetName: "C" }])).toBe("Lobby TV #1 and 2 more");
  });
});
