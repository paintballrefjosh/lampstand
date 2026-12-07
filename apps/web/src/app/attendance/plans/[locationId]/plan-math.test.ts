import { describe, expect, it } from "vitest";
import { PLAN_OBJECT_DEFAULTS, type CountBox, type PlanObject } from "@lampstand/shared";
import { fitsOutline, keepInside, keepInsideOutline, resizeBox, resizeObject, toWorld } from "./plan-math";

const rect = (over: Partial<PlanObject> = {}): PlanObject => ({ id: "a", type: "rectangle", name: "", x: 10, y: 5, widthFt: 4, depthFt: 2, rotationDeg: 0, locked: false, order: 0, ...over }) as PlanObject;

describe("resizing from the bottom-right handle", () => {
  it("leaves the top-left corner where it was", () => {
    const r = resizeObject(rect(), { x: 14, y: 8 }, 0);
    expect(r.x - r.widthFt / 2).toBeCloseTo(8);
    expect(r.y - r.depthFt / 2).toBeCloseTo(4);
    expect(r.widthFt).toBeCloseTo(6);
    expect(r.depthFt).toBeCloseTo(4);
  });
  it("keeps the corner fixed on a rotated shape too", () => {
    const o = rect({ rotationDeg: 30 });
    const before = toWorld({ x: -2, y: -1 }, o.x, o.y, 30);
    const p = toWorld({ x: 5, y: 3 }, o.x, o.y, 30);
    const r = resizeObject(o, p, 0);
    const after = toWorld({ x: -r.widthFt / 2, y: -r.depthFt / 2 }, r.x, r.y, 30);
    expect(after.x).toBeCloseTo(before.x, 2);
    expect(after.y).toBeCloseTo(before.y, 2);
    expect(r.widthFt).toBeCloseTo(7);
  });
  it("moving only right changes only the width", () => {
    const r = resizeObject(rect(), { x: 15, y: 6 }, 0);
    expect(r.depthFt).toBeCloseTo(2);
    expect(r.y).toBeCloseTo(5);
  });
  it("a chair row keeps its left end", () => {
    const row = rect({ type: "chair-row", ...PLAN_OBJECT_DEFAULTS["chair-row"], x: 10, y: 5 } as Partial<PlanObject>);
    const left = row.x - row.widthFt / 2;
    const r = resizeObject(row, { x: left + 8, y: 5.25 }, 0);
    expect(r.x - r.widthFt / 2).toBeCloseTo(left, 2);
  });
});

describe("resizing a count box", () => {
  it("holds the top-left corner", () => {
    const b: CountBox = { id: "b", label: "L", x: 10, y: 5, widthFt: 4, depthFt: 2, capacity: null } as CountBox;
    const r = resizeBox(b, { x: 15, y: 7 }, 0);
    expect(r.x - r.widthFt / 2).toBeCloseTo(8);
    expect(r.y - r.depthFt / 2).toBeCloseTo(4);
    expect(r.widthFt).toBeCloseTo(7);
    expect(r.depthFt).toBeCloseTo(3);
  });
});

describe("keepInside", () => {
  const base = { id: "a", type: "rectangle", name: "", x: 5, y: 5, widthFt: 10, depthFt: 6, rotationDeg: 0, locked: false, order: 1 } as PlanObject;
  it("slides an object that pokes past a wall back in", () => {
    expect(keepInside({ ...base, x: 2 }, 100, 80).x).toBe(5);
    expect(keepInside({ ...base, x: 99, y: 79 }, 100, 80)).toMatchObject({ x: 95, y: 77 });
  });
  it("leaves an object that fits alone and accounts for rotation", () => {
    expect(keepInside(base, 100, 80)).toBe(base);
    expect(keepInside({ ...base, x: 3, y: 5, rotationDeg: 90 }, 100, 80).x).toBe(3);
  });
});

describe("a room that is not a rectangle", () => {
  // An L: the whole top 30 ft, and the left 30 ft of the rest.
  const L = [
    { x: 0, y: 0 },
    { x: 60, y: 0 },
    { x: 60, y: 30 },
    { x: 30, y: 30 },
    { x: 30, y: 60 },
    { x: 0, y: 60 },
  ];
  it("fits inside the walls, and not across the missing corner", () => {
    expect(fitsOutline(rect({ x: 10, y: 50 }), L)).toBe(true);
    expect(fitsOutline(rect({ x: 50, y: 10 }), L)).toBe(true);
    expect(fitsOutline(rect({ x: 50, y: 50 }), L)).toBe(false);
  });
  it("a shape straddling the inner corner is outside even though its own corners are on the floor", () => {
    expect(fitsOutline(rect({ x: 30, y: 30, widthFt: 8, depthFt: 8 }), L)).toBe(false);
  });
  it("slides the shortest way back onto the floor", () => {
    const out = keepInsideOutline(rect({ x: 50, y: 40 }), L);
    expect(fitsOutline(out, L)).toBe(true);
    expect(Math.hypot(out.x - 50, out.y - 40)).toBeLessThan(12);
    expect(out.widthFt).toBe(4);
  });
  it("leaves what already fits alone, and works for a count box and a turned row", () => {
    const o = rect({ x: 10, y: 10 });
    expect(keepInsideOutline(o, L)).toBe(o);
    const b = { id: "b", label: "Block", x: 50, y: 50, widthFt: 10, depthFt: 8, capacity: null } as CountBox;
    expect(fitsOutline(keepInsideOutline(b, L), L)).toBe(true);
    const row = rect({ type: "chair-row", x: 50, y: 45, widthFt: 14, depthFt: 1.6, rotationDeg: 40 } as Partial<PlanObject>);
    expect(fitsOutline(keepInsideOutline(row, L), L)).toBe(true);
  });
  it("a rectangle (no outline) is never moved by it", () => {
    const o = rect({ x: 50, y: 50 });
    expect(keepInsideOutline(o, null)).toBe(o);
  });
});
