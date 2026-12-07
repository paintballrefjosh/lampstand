import { describe, expect, it } from "vitest";
import {
  SEAT_CHANGED,
  countFloorPeople,
  fisheyeFresh,
  onRoomFloor,
  outlineProblem,
  ownerOf,
  planSeats,
  pointInPolygon,
  savePlanSchema,
  seatStates,
  type Fisheye,
  type FloorPerson,
  type PlanSeat,
  type SeatCamera,
} from "@lampstand/shared";

const fish = (x: number, y: number, extra: Partial<Fisheye> = {}): Fisheye => ({ x, y, heightFt: 14, rotationDeg: 0, flip: false, lens: "equidistant", fovDeg: 180, cx: 0.5, cy: 0.5, radius: 0.5, maxAngleDeg: 65, ...extra });
const person = (x: number, y: number, score = 0.9): FloorPerson => ({ x, y, score, u: 0.5, v: 0.5 });
const room = { widthFt: 80, depthFt: 60, outline: null };

describe("attendance seats: where the chairs are", () => {
  it("a chair is one seat and a row is `count` seats centered on it, spaced like the drawing", () => {
    const seats = planSeats([
      { id: "c1", type: "chair", x: 5, y: 6, rotationDeg: 0 },
      { id: "r1", type: "chair-row", x: 20, y: 10, rotationDeg: 0, count: 4, spacingFt: 2 },
    ]);
    expect(seats.map((s) => s.id)).toEqual(["c1", "r1#0", "r1#1", "r1#2", "r1#3"]);
    expect(seats.slice(1).map((s) => s.x)).toEqual([17, 19, 21, 23]);
    expect(seats.slice(1).every((s) => s.y === 10)).toBe(true);
  });
  it("a turned row runs along its own direction", () => {
    const seats = planSeats([{ id: "r", type: "chair-row", x: 10, y: 10, rotationDeg: 90, count: 3, spacingFt: 2 }]);
    expect(seats.map((s) => [Math.round(s.x), Math.round(s.y)])).toEqual([
      [10, 8],
      [10, 10],
      [10, 12],
    ]);
  });
  it("tables, stages and people are not seats", () => {
    expect(planSeats([{ id: "t", type: "table", x: 1, y: 1, rotationDeg: 0 }, { id: "p", type: "person", x: 2, y: 2, rotationDeg: 0 }])).toEqual([]);
  });
});

describe("attendance fisheye counting: who counts a person", () => {
  const a = { id: "a", fisheye: fish(20, 30) };
  const b = { id: "b", fisheye: fish(60, 30) };
  it("the camera nearer to straight down over the spot owns it", () => {
    expect(ownerOf([a, b], 25, 30)).toBe("a");
    expect(ownerOf([a, b], 55, 30)).toBe("b");
    expect(ownerOf([a, b], 40.5, 30)).toBe("b");
  });
  it("a spot no camera can see has no owner", () => {
    expect(ownerOf([a, b], 40, 80)).toBe(null);
  });
  it("the lower id wins a tie, so two nodes agree", () => {
    expect(ownerOf([b, a].map((c) => ({ ...c, fisheye: fish(40, 30) })), 41, 30)).toBe("a");
  });
  it("a person between two cameras is counted by exactly one of them", () => {
    const people = [person(30, 30), person(38, 30), person(42, 30), person(50, 30)];
    const mine = countFloorPeople(people, 0.4, a, [b], room);
    const theirs = countFloorPeople(people, 0.4, b, [a], room);
    expect(mine.count + theirs.count).toBe(people.length);
  });
  it("when the other camera is not reading, this one counts what only it can see", () => {
    // 14 ft up a camera sees about 25 ft out: the first person is in view of both cameras, the second only of b.
    const people = [person(36, 30), person(47, 30)];
    expect(countFloorPeople(people, 0.4, a, [], room).count).toBe(1);
    expect(countFloorPeople(people, 0.4, b, [], room).count).toBe(2);
  });
  it("a person the detector is unsure of, or outside the room, is not counted", () => {
    expect(countFloorPeople([person(30, 30, 0.2)], 0.4, a, [], room).count).toBe(0);
    expect(countFloorPeople([person(-9, 30)], 0.4, { id: "c", fisheye: fish(0, 30) }, [], room).count).toBe(0);
  });
  it("marks who is counted, for the camera's page", () => {
    const r = countFloorPeople([person(30, 30), person(55, 30, 0.1)], 0.4, a, [b], room);
    expect(r.people.map((p) => p.own)).toEqual([true, false]);
  });
});

describe("attendance fisheye: is a camera reading now", () => {
  const base = { lastError: null, intervalSec: 60, enabled: true };
  const now = new Date("2026-12-07T12:00:00Z");
  it("a reading inside four intervals (at least two minutes) is fresh", () => {
    expect(fisheyeFresh({ ...base, lastReadAt: "2026-12-07T11:58:30Z" }, now)).toBe(true);
    expect(fisheyeFresh({ ...base, lastReadAt: "2026-12-07T11:55:00Z" }, now)).toBe(false);
  });
  it("an error, a camera that is off or one never read is not", () => {
    expect(fisheyeFresh({ ...base, lastReadAt: "2026-12-07T11:59:50Z", lastError: "no picture" }, now)).toBe(false);
    expect(fisheyeFresh({ ...base, lastReadAt: "2026-12-07T11:59:50Z", enabled: false }, now)).toBe(false);
    expect(fisheyeFresh({ ...base, lastReadAt: null }, now)).toBe(false);
  });
});

describe("attendance seat view", () => {
  const seats: PlanSeat[] = [
    { id: "s0", x: 20, y: 30 },
    { id: "s1", x: 22, y: 30 },
    { id: "s2", x: 24, y: 30 },
    { id: "far", x: 70, y: 30 },
  ];
  const cam = (people: FloorPerson[], seatChange: Record<string, number> | null = null): SeatCamera => ({ id: "a", fisheye: fish(22, 30), confidence: 0.4, people, seatChange });

  it("a person on a seat takes it; the others are free; a seat far from every camera is unknown", () => {
    const out = seatStates(seats, [cam([person(22.3, 30.2)])]);
    expect(out.map((s) => s.state)).toEqual(["free", "taken", "free", "unknown"]);
  });
  it("one person takes one seat, the nearest", () => {
    const out = seatStates(seats, [cam([person(21, 30)])]);
    expect(out.filter((s) => s.state === "taken")).toHaveLength(1);
  });
  it("two people close together take two seats", () => {
    const out = seatStates(seats, [cam([person(20.2, 30), person(22.2, 30)])]);
    expect(out.map((s) => s.state).slice(0, 3)).toEqual(["taken", "taken", "free"]);
  });
  it("the same person seen by two cameras is one person", () => {
    const two = [cam([person(21, 30)]), { ...cam([person(21.5, 30.1)]), id: "b" }];
    expect(seatStates(seats, two).filter((s) => s.state === "taken")).toHaveLength(1);
  });
  it("a person the detector doubts does not take a seat", () => {
    expect(seatStates(seats, [cam([person(22, 30, 0.2)])])[1]!.state).toBe("free");
  });
  it("a seat that differs from the empty room with nobody seen on it is unknown, not free", () => {
    const out = seatStates(seats, [cam([], { s0: 0.01, s1: SEAT_CHANGED + 0.05, s2: 0.02 })]);
    expect(out.map((s) => s.state).slice(0, 3)).toEqual(["free", "unknown", "free"]);
  });
  it("no camera reading means every seat is unknown", () => {
    expect(seatStates(seats, []).every((s) => s.state === "unknown")).toBe(true);
  });
  it("a seat past 45 degrees from straight down is not judged", () => {
    // 14 ft up: 45 degrees is about 12.6 ft from the spot under the camera (seat height 1.5 ft).
    const out = seatStates([{ id: "near", x: 30, y: 30 }, { id: "edge", x: 38, y: 30 }], [cam([])]);
    expect(out.map((s) => s.state)).toEqual(["free", "unknown"]);
  });
});

describe("attendance room outline", () => {
  const L = [
    { x: 0, y: 0 },
    { x: 60, y: 0 },
    { x: 60, y: 30 },
    { x: 30, y: 30 },
    { x: 30, y: 60 },
    { x: 0, y: 60 },
  ];
  it("point in polygon, for a room shaped like an L", () => {
    expect(pointInPolygon(L, 10, 50)).toBe(true);
    expect(pointInPolygon(L, 50, 10)).toBe(true);
    expect(pointInPolygon(L, 50, 50)).toBe(false);
  });
  it("floor: the rectangle, or the outline with a foot of give at a wall", () => {
    expect(onRoomFloor({ widthFt: 60, depthFt: 60, outline: null }, 50, 50)).toBe(true);
    expect(onRoomFloor({ widthFt: 60, depthFt: 60, outline: L }, 50, 50)).toBe(false);
    expect(onRoomFloor({ widthFt: 60, depthFt: 60, outline: L }, 30.6, 45)).toBe(true);
    expect(onRoomFloor({ widthFt: 60, depthFt: 60, outline: L }, 32, 45)).toBe(false);
  });
  it("is checked: corners inside the room, no crossing walls, some floor", () => {
    expect(outlineProblem(L, 60, 60)).toBeNull();
    expect(outlineProblem(L, 50, 60)).toMatch(/outside/);
    expect(outlineProblem([{ x: 0, y: 0 }, { x: 10, y: 10 }, { x: 10, y: 0 }, { x: 0, y: 10 }], 60, 60)).toMatch(/crosses/);
    expect(outlineProblem([{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 0, y: 1 }], 60, 60)).toMatch(/almost no floor/);
    expect(outlineProblem([{ x: 0, y: 0 }, { x: 1, y: 0 }], 60, 60)).toMatch(/at least 3/);
  });
  it("is part of saving a plan; leaving it out keeps what is saved, null makes a rectangle again", () => {
    const base = { widthFt: 60, depthFt: 60, objects: [], boxes: [] };
    expect(savePlanSchema.parse(base).outline).toBeUndefined();
    expect(savePlanSchema.parse({ ...base, outline: null }).outline).toBeNull();
    expect(savePlanSchema.safeParse({ ...base, outline: L }).success).toBe(true);
    expect(savePlanSchema.safeParse({ ...base, widthFt: 40, outline: L }).success).toBe(false);
  });
});
