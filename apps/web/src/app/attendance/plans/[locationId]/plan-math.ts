import { PLAN_LINE_TYPES, normalizePlanObject, nearOrInPolygon, type CountBox, type PlanObject, type PlanPoint } from "@lampstand/shared";

/** Geometry of the plan editor, kept apart from the component so it can be tested. Metres, y down, rotation clockwise in degrees. */

export const snap = (v: number, step: number): number => (step > 0 ? Math.round(v / step) * step : v);
export const round3 = (v: number): number => Math.round(v * 1000) / 1000;

/** A point in the frame of an object centered at (cx, cy) and rotated `deg` (the inverse of the object's own transform). */
export function toLocal(p: PlanPoint, cx: number, cy: number, deg: number): PlanPoint {
  const r = (-deg * Math.PI) / 180;
  const dx = p.x - cx;
  const dy = p.y - cy;
  return { x: dx * Math.cos(r) - dy * Math.sin(r), y: dx * Math.sin(r) + dy * Math.cos(r) };
}

export function toWorld(p: PlanPoint, cx: number, cy: number, deg: number): PlanPoint {
  const r = (deg * Math.PI) / 180;
  return { x: cx + p.x * Math.cos(r) - p.y * Math.sin(r), y: cy + p.x * Math.sin(r) + p.y * Math.cos(r) };
}

/**
 * Resizing holds the top-left corner (in the object's own frame) where it is and moves the bottom-right one to the pointer, so a
 * shape only grows in the directions the pointer travels. `next` holds the new size; the center follows from the fixed corner.
 */
function holdTopLeft(o: PlanObject, next: PlanObject): PlanObject {
  const corner = toWorld({ x: -o.widthFt / 2, y: -o.depthFt / 2 }, o.x, o.y, o.rotationDeg);
  const center = toWorld({ x: next.widthFt / 2, y: next.depthFt / 2 }, corner.x, corner.y, o.rotationDeg);
  return { ...next, x: round3(center.x), y: round3(center.y) };
}

export function resizeObject(o: PlanObject, pointer: PlanPoint, step: number): PlanObject {
  const local = toLocal(pointer, o.x, o.y, o.rotationDeg);
  const fromLeft = local.x + o.widthFt / 2; // how far the pointer is from the fixed left edge
  const fromTop = local.y + o.depthFt / 2;
  if (o.type === "chair-row") {
    const spacing = o.spacingFt ?? 1.8;
    const count = Math.max(1, Math.min(200, Math.round(fromLeft / spacing)));
    return holdTopLeft(o, normalizePlanObject({ ...o, count, depthFt: Math.max(0.5, round3(snap(fromTop, step))) }));
  }
  if (o.type === "label") return holdTopLeft(o, { ...o, depthFt: Math.max(0.5, Math.min(16, round3(snap(fromTop, 0.1)))) });
  return holdTopLeft(o, { ...o, widthFt: Math.max(0.25, round3(snap(fromLeft, step))), depthFt: Math.max(0.25, round3(snap(fromTop, step))) });
}

export function resizeBox(b: CountBox, pointer: PlanPoint, step: number): CountBox {
  const left = b.x - b.widthFt / 2;
  const top = b.y - b.depthFt / 2;
  const widthFt = Math.max(1.5, round3(snap(pointer.x - left, step)));
  const depthFt = Math.max(1.5, round3(snap(pointer.y - top, step)));
  return { ...b, widthFt, depthFt, x: round3(left + widthFt / 2), y: round3(top + depthFt / 2) };
}

/** The angle that points a rotation handle at `pointer`, with 0 = the handle straight above the center. */
export function angleTo(pointer: PlanPoint, cx: number, cy: number, step = 5): number {
  const deg = (Math.atan2(pointer.x - cx, -(pointer.y - cy)) * 180) / Math.PI;
  const snapped = snap(deg, step);
  return round3(((snapped % 360) + 540) % 360 - 180);
}

/** A line or polyline with its vertices given as plan coordinates: the center becomes the middle of their box. */
export function withAbsolutePoints(o: PlanObject, abs: PlanPoint[]): PlanObject {
  const xs = abs.map((p) => p.x);
  const ys = abs.map((p) => p.y);
  const cx = (Math.min(...xs) + Math.max(...xs)) / 2;
  const cy = (Math.min(...ys) + Math.max(...ys)) / 2;
  return normalizePlanObject({ ...o, rotationDeg: 0, x: round3(cx), y: round3(cy), points: abs.map((p) => ({ x: round3(p.x - cx), y: round3(p.y - cy) })) });
}

export function absolutePoints(o: PlanObject): PlanPoint[] {
  return (o.points ?? []).map((p) => toWorld(p, o.x, o.y, o.rotationDeg));
}

export const isLine = (o: PlanObject): boolean => PLAN_LINE_TYPES.includes(o.type);

/** Move everything an object is drawn from by (dx, dy) (a line's points are relative to its center, so only the center moves). */
export function moveBy(o: PlanObject, dx: number, dy: number): PlanObject {
  return { ...o, x: round3(o.x + dx), y: round3(o.y + dy) };
}

/** Is the point inside the (rotated) box of an object, grown by `slop` feet so thin things can be picked? */
export function hits(o: PlanObject, p: PlanPoint, slop = 0.5): boolean {
  if (isLine(o)) {
    const pts = absolutePoints(o);
    for (let i = 0; i < pts.length - 1; i++) if (distToSegment(p, pts[i]!, pts[i + 1]!) <= Math.max(slop, 0.6)) return true;
    return false;
  }
  const l = toLocal(p, o.x, o.y, o.rotationDeg);
  if (o.type === "label") return Math.abs(l.x) <= Math.max(o.widthFt / 2, (o.name.length * o.depthFt * 0.58) / 2) + slop && Math.abs(l.y) <= o.depthFt / 2 + slop;
  return Math.abs(l.x) <= o.widthFt / 2 + slop && Math.abs(l.y) <= o.depthFt / 2 + slop;
}

function distToSegment(p: PlanPoint, a: PlanPoint, b: PlanPoint): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

export function boxHits(b: CountBox, p: PlanPoint): boolean {
  return Math.abs(p.x - b.x) <= b.widthFt / 2 && Math.abs(p.y - b.y) <= b.depthFt / 2;
}

/** The corners of what an object is drawn from (a line's points, or its rotated box), in plan coordinates. */
export function cornersOf(o: PlanObject): PlanPoint[] {
  if (isLine(o)) return absolutePoints(o);
  const w = o.type === "label" ? Math.max(o.widthFt, o.name.length * o.depthFt * 0.58) : o.widthFt;
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) => toWorld({ x: (sx! * w) / 2, y: (sy! * o.depthFt) / 2 }, o.x, o.y, o.rotationDeg));
}

/** The box (plan coordinates) that encloses everything an object is drawn from, rotation included. */
export function boundsOf(o: PlanObject): { minX: number; minY: number; maxX: number; maxY: number } {
  let pts = cornersOf(o);
  if (pts.length === 0) pts = [{ x: o.x, y: o.y }];
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  return { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
}

/** The shift (never a resize) that brings a box that spans [min, max] inside [0, limit]; a box larger than the room sits at the near wall. */
function pull(min: number, max: number, limit: number): number {
  if (max - min >= limit) return -min;
  if (min < 0) return -min;
  if (max > limit) return limit - max;
  return 0;
}

/** Slide an object (or count box) so it lies inside the walls of a `w` by `d` foot room. */
export function keepInside<T extends PlanObject | CountBox>(item: T, w: number, d: number): T {
  const b = "label" in item
    ? { minX: item.x - item.widthFt / 2, maxX: item.x + item.widthFt / 2, minY: item.y - item.depthFt / 2, maxY: item.y + item.depthFt / 2 }
    : boundsOf(item);
  const dx = pull(b.minX, b.maxX, w);
  const dy = pull(b.minY, b.maxY, d);
  if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) return item;
  return { ...item, x: round3(item.x + dx), y: round3(item.y + dy) };
}

export const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

export function newId(): string {
  // `crypto.randomUUID` needs a secure context, and an install may be opened over plain http on the LAN.
  return Math.random().toString(36).slice(2, 6) + Date.now().toString(36).slice(-4);
}

/** The corners of a count box. */
function boxCorners(b: CountBox): PlanPoint[] {
  return [
    { x: b.x - b.widthFt / 2, y: b.y - b.depthFt / 2 },
    { x: b.x + b.widthFt / 2, y: b.y - b.depthFt / 2 },
    { x: b.x + b.widthFt / 2, y: b.y + b.depthFt / 2 },
    { x: b.x - b.widthFt / 2, y: b.y + b.depthFt / 2 },
  ];
}

/** Does an object or count box lie inside the room's outline: every corner on the floor, and no wall corner poking into it? */
export function fitsOutline(item: PlanObject | CountBox, outline: readonly PlanPoint[]): boolean {
  const corners = "label" in item ? boxCorners(item) : cornersOf(item);
  if (!corners.every((c) => nearOrInPolygon(outline, c.x, c.y, 0.02))) return false;
  const line = !("label" in item) && isLine(item);
  if (line || corners.length !== 4) return true;
  // A reflex corner of the walls inside the shape means it straddles the wall.
  const [a, , c] = corners as [PlanPoint, PlanPoint, PlanPoint, PlanPoint];
  const cx = (a.x + c.x) / 2;
  const cy = (a.y + c.y) / 2;
  const deg = "label" in item ? 0 : item.rotationDeg;
  const hw = "label" in item ? item.widthFt / 2 : Math.hypot(corners[1]!.x - a.x, corners[1]!.y - a.y) / 2;
  const hd = "label" in item ? item.depthFt / 2 : Math.hypot(corners[3]!.x - a.x, corners[3]!.y - a.y) / 2;
  return !outline.some((v) => {
    const l = toLocal(v, cx, cy, deg);
    return Math.abs(l.x) < hw - 0.05 && Math.abs(l.y) < hd - 0.05;
  });
}

/**
 * Slide an object (or count box) the shortest way that puts it inside the outline, trying rings of growing radius around where it is.
 * One that cannot fit anywhere (larger than the room) is left alone.
 */
export function keepInsideOutline<T extends PlanObject | CountBox>(item: T, outline: readonly PlanPoint[] | null): T {
  if (!outline || outline.length < 3 || fitsOutline(item, outline)) return item;
  for (let r = 0.5; r <= 150; r += 0.5) {
    const n = Math.max(8, Math.round(r * 4));
    let best: { dx: number; dy: number } | null = null;
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2;
      const dx = r * Math.cos(a);
      const dy = r * Math.sin(a);
      if (fitsOutline({ ...item, x: item.x + dx, y: item.y + dy }, outline)) {
        best = { dx, dy };
        break;
      }
    }
    if (best) return { ...item, x: round3(item.x + best.dx), y: round3(item.y + best.dy) };
  }
  return item;
}

