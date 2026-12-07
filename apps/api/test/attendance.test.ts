import { describe, expect, it } from "vitest";
import {
  cameraPeak,
  countDetections,
  createAttendanceEventSchema,
  createCameraSchema,
  createSeriesSchema,
  eventFigure,
  eventPhase,
  insideZone,
  latestPerBox,
  normalizePlanObject,
  planObjectSchema,
  savePlanSchema,
  seriesOccurrences,
} from "@lampstand/shared";

describe("attendance: recurring series", () => {
  const s = { weekdays: [7], startTime: "10:30", startsOn: "2026-12-01", endsOn: null };
  it("makes every Sunday in the window at the site's wall-clock time", () => {
    const at = seriesOccurrences(s, "America/New_York", new Date("2026-12-01T00:00:00Z"), new Date("2026-12-31T00:00:00Z"));
    expect(at.map((d) => d.toISOString())).toEqual(["2026-12-06T15:30:00.000Z", "2026-12-13T15:30:00.000Z", "2026-12-20T15:30:00.000Z", "2026-12-27T15:30:00.000Z"]);
  });
  it("keeps 10:30 local across a clock change", () => {
    const at = seriesOccurrences({ ...s, startsOn: "2026-03-01" }, "America/New_York", new Date("2026-03-01T00:00:00Z"), new Date("2026-03-20T00:00:00Z"));
    expect(at.map((d) => d.toISOString())).toEqual(["2026-03-01T15:30:00.000Z", "2026-03-08T14:30:00.000Z", "2026-03-15T14:30:00.000Z"]);
  });
  it("respects the start and end dates and several weekdays", () => {
    const at = seriesOccurrences({ weekdays: [3, 7], startTime: "19:00", startsOn: "2026-12-09", endsOn: "2026-12-13" }, "UTC", new Date("2026-12-01T00:00:00Z"), new Date("2027-01-31T00:00:00Z"));
    expect(at.map((d) => d.toISOString())).toEqual(["2026-12-09T19:00:00.000Z", "2026-12-13T19:00:00.000Z"]);
  });
  it("refuses an end before the start", () => {
    expect(createSeriesSchema.safeParse({ title: "x", weekdays: [7], startTime: "10:00", startsOn: "2026-12-10", endsOn: "2026-12-01" }).success).toBe(false);
  });
});

describe("attendance: counts", () => {
  it("takes the latest number per box, and sums them", () => {
    const r = latestPerBox([
      { boxId: "a", count: 40, at: "2026-12-06T10:00:00Z" },
      { boxId: "b", count: 25, at: "2026-12-06T10:01:00Z" },
      { boxId: "a", count: 55, at: "2026-12-06T10:05:00Z" },
      { boxId: "a", count: 10, at: "2026-12-06T09:00:00Z" },
    ]);
    expect(r.byBox.get("a")).toBe(55);
    expect(r.total).toBe(80);
  });
  it("has no total with nothing entered, and counts zero as a number", () => {
    expect(latestPerBox([]).total).toBeNull();
    expect(latestPerBox([{ boxId: null, count: 0, at: new Date() }]).total).toBe(0);
  });
  it("prefers a person's count to the camera's", () => {
    expect(eventFigure(120, 150)).toMatchObject({ figure: 120, figureSource: "manual" });
    expect(eventFigure(null, 150)).toMatchObject({ figure: 150, figureSource: "camera" });
    expect(eventFigure(null, null).figure).toBeNull();
  });
  it("takes the peak of the cameras' combined latest readings", () => {
    const p = cameraPeak([
      { cameraId: "c1", count: 30, at: "2026-12-06T10:00:00Z" },
      { cameraId: "c2", count: 20, at: "2026-12-06T10:00:10Z" },
      { cameraId: "c1", count: 10, at: "2026-12-06T10:10:00Z" },
    ]);
    expect(p).toBe(50);
    expect(cameraPeak([])).toBeNull();
  });
  it("says when an event is on", () => {
    const now = new Date("2026-12-06T10:30:00Z");
    expect(eventPhase("2026-12-06T10:00:00Z", "2026-12-06T11:30:00Z", now)).toBe("now");
    expect(eventPhase("2026-12-06T12:00:00Z", "2026-12-06T13:00:00Z", now)).toBe("upcoming");
    expect(eventPhase("2026-12-06T08:00:00Z", "2026-12-06T09:00:00Z", now)).toBe("past");
  });
});

describe("attendance: camera detections", () => {
  const zone = [{ x: 0, y: 0.4 }, { x: 1, y: 0.4 }, { x: 1, y: 1 }, { x: 0, y: 1 }];
  it("tests a point against the zone", () => {
    expect(insideZone(zone, 0.5, 0.7)).toBe(true);
    expect(insideZone(zone, 0.5, 0.2)).toBe(false);
    expect(insideZone(null, 5, 5)).toBe(true);
  });
  it("counts people over the confidence whose feet are in the zone", () => {
    const d = [
      { x: 0.1, y: 0.5, w: 0.05, h: 0.2, score: 0.9 }, // feet at 0.7: in
      { x: 0.4, y: 0.1, w: 0.05, h: 0.2, score: 0.9 }, // feet at 0.3: on the stage, out
      { x: 0.6, y: 0.6, w: 0.05, h: 0.2, score: 0.2 }, // too unsure
      { x: 0.8, y: 0.6, w: 0.05, h: 0.2, score: 0.5 }, // in
    ];
    expect(countDetections(d, 0.4, zone)).toBe(2);
    expect(countDetections(d, 0.4, null)).toBe(3);
  });
  it("needs one source for a camera and refuses loopback and one-word names", () => {
    const base = { name: "Back", locationId: "00000000-0000-4000-8000-000000000001" };
    expect(createCameraSchema.safeParse({ ...base, sourceUrl: "rtsp://cam.lan/stream1" }).success).toBe(true);
    expect(createCameraSchema.safeParse({ ...base, unifiCameraId: "abc" }).success).toBe(true);
    expect(createCameraSchema.safeParse({ ...base, sourceUrl: "rtsp://cam.lan/s", unifiCameraId: "abc" }).success).toBe(false);
    expect(createCameraSchema.safeParse({ ...base, sourceUrl: "rtsp://localhost/s" }).success).toBe(false);
    expect(createCameraSchema.safeParse({ ...base, sourceUrl: "rtsp://api/s" }).success).toBe(false);
    expect(createCameraSchema.safeParse({ ...base, sourceUrl: "file:///etc/passwd" }).success).toBe(false);
  });
});

describe("attendance: floor plans", () => {
  it("keeps a chair row's width in step with its chairs, and a line's size with its points", () => {
    const row = planObjectSchema.parse({ id: "r", type: "chair-row", x: 0, y: 0, widthFt: 1, depthFt: 0.5, count: 10, spacingFt: 0.5 });
    expect(normalizePlanObject(row).widthFt).toBe(5);
    const line = planObjectSchema.parse({ id: "l", type: "line", x: 0, y: 0, widthFt: 1, depthFt: 1, points: [{ x: -2, y: 0 }, { x: 2, y: 1 }] });
    expect(normalizePlanObject(line)).toMatchObject({ widthFt: 4, depthFt: 1 });
  });
  it("refuses points on a box and a count on a table", () => {
    expect(planObjectSchema.safeParse({ id: "x", type: "table", x: 0, y: 0, widthFt: 1, depthFt: 1, points: [{ x: 0, y: 0 }, { x: 1, y: 1 }] }).success).toBe(false);
    expect(planObjectSchema.safeParse({ id: "x", type: "table", x: 0, y: 0, widthFt: 1, depthFt: 1, count: 3 }).success).toBe(false);
  });
  it("refuses two count boxes with the same id or the same name", () => {
    const box = (id: string, label: string) => ({ id, label, x: 1, y: 1, widthFt: 2, depthFt: 2 });
    const plan = (boxes: unknown[]) => savePlanSchema.safeParse({ widthFt: 20, depthFt: 15, objects: [], boxes });
    expect(plan([box("a", "Left"), box("b", "Right")]).success).toBe(true);
    expect(plan([box("a", "Left"), box("a", "Right")]).success).toBe(false);
    expect(plan([box("a", "Left"), box("b", "left")]).success).toBe(false);
  });
  it("takes an event with a time zone offset only", () => {
    expect(createAttendanceEventSchema.safeParse({ title: "Sunday", startsAt: "2026-12-06T10:30:00-05:00" }).success).toBe(true);
    expect(createAttendanceEventSchema.safeParse({ title: "Sunday", startsAt: "2026-12-06 10:30" }).success).toBe(false);
  });
});
