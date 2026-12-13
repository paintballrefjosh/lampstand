import { z } from "zod";
import { zonedParts, zonedTimeToUtc } from "../dashboard/zoned";

/**
 * Attendance (docs/attendance.md): events with a head count, entered by hand on a floor plan or read from cameras.
 *
 * A room's **plan** is a drawing in feet (origin top-left of the room, +x right, +y down) of the things in it, on top of an
 * optional uploaded picture, plus any number of **count boxes**: the labeled rectangles a counter types a number into
 * ("Left block", "Balcony", "Tech booth"). The drawn objects mirror the Beacon lighting project's room objects (rectangle,
 * ellipse, line, polyline, person, chair, chair row, label ...) with the church-room additions table and booth.
 */

export const PLAN_OBJECT_TYPES = ["rectangle", "ellipse", "line", "polyline", "stage", "booth", "table", "chair", "chair-row", "person", "label"] as const;
export const planObjectTypeSchema = z.enum(PLAN_OBJECT_TYPES);
export type PlanObjectType = (typeof PLAN_OBJECT_TYPES)[number];

/** Types drawn as a line through `points` rather than as a box. */
export const PLAN_LINE_TYPES: readonly PlanObjectType[] = ["line", "polyline"];

export const PLAN_OBJECT_LABELS: Record<PlanObjectType, string> = {
  rectangle: "Rectangle",
  ellipse: "Circle / oval",
  line: "Line",
  polyline: "Polyline",
  stage: "Stage",
  booth: "Tech booth",
  table: "Table",
  chair: "Chair",
  "chair-row": "Row of chairs",
  person: "Person",
  label: "Text",
};

/** Starting size in feet of what the palette places. `drawn` shapes are sized by dragging; the rest are placed with a click. */
export const PLAN_OBJECT_DEFAULTS: Record<PlanObjectType, { widthFt: number; depthFt: number; drawn: boolean; count?: number; spacingFt?: number }> = {
  rectangle: { widthFt: 10, depthFt: 6.5, drawn: true },
  ellipse: { widthFt: 6.5, depthFt: 6.5, drawn: true },
  line: { widthFt: 6.5, depthFt: 0.03, drawn: true },
  polyline: { widthFt: 6.5, depthFt: 6.5, drawn: true },
  stage: { widthFt: 26, depthFt: 10, drawn: true },
  booth: { widthFt: 8, depthFt: 5, drawn: true },
  table: { widthFt: 6, depthFt: 3, drawn: false },
  chair: { widthFt: 1.5, depthFt: 1.5, drawn: false },
  "chair-row": { widthFt: 14.4, depthFt: 1.6, drawn: true, count: 8, spacingFt: 1.8 },
  person: { widthFt: 1.6, depthFt: 1.6, drawn: false },
  label: { widthFt: 6.5, depthFt: 1.6, drawn: false },
};

const feet = z.number().min(-3000).max(3000);
const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/);

export const planPointSchema = z.object({ x: feet, y: feet });
export type PlanPoint = z.infer<typeof planPointSchema>;

export const PLAN_MAX_OBJECTS = 600;
export const PLAN_MAX_BOXES = 60;
export const PLAN_MAX_OUTLINE_POINTS = 100;

export const planObjectSchema = z
  .object({
    id: z.string().min(1).max(40),
    type: planObjectTypeSchema,
    /** Text of a `label`; a caption for anything else. */
    name: z.string().trim().max(100).default(""),
    /** Center, feet. */
    x: feet,
    y: feet,
    widthFt: z.number().min(0.01).max(3000),
    depthFt: z.number().min(0.01).max(3000),
    /** Clockwise as seen on the plan, degrees. */
    rotationDeg: z.number().min(-360).max(360).default(0),
    color: hexColor.optional(),
    locked: z.boolean().default(false),
    /** Higher is drawn later (in front). */
    order: z.number().int().min(-100000).max(100000).default(0),
    /** `line` and `polyline`: vertices in feet relative to the center. */
    points: z.array(planPointSchema).min(2).max(200).optional(),
    /** `chair-row`: how many chairs and how far apart their centers are. */
    count: z.number().int().min(1).max(200).optional(),
    spacingFt: z.number().min(0.3).max(16).optional(),
  })
  .superRefine((v, ctx) => {
    const issue = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
    if (v.type === "line" && v.points?.length !== 2) issue("points", "a line has exactly 2 points");
    else if (v.type === "polyline" && !v.points) issue("points", "a polyline needs at least 2 points");
    else if (!PLAN_LINE_TYPES.includes(v.type) && v.points) issue("points", `a ${v.type} has no points`);
    if (v.type !== "chair-row" && (v.count !== undefined || v.spacingFt !== undefined)) issue("count", "only a row of chairs has a count");
  });
export type PlanObject = z.infer<typeof planObjectSchema>;

/** A rectangle on the plan a counter types a number into. Its `id` is what counts refer to, so it never changes. */
export const countBoxSchema = z.object({
  id: z.string().min(1).max(40),
  label: z.string().trim().min(1).max(60),
  x: feet,
  y: feet,
  widthFt: z.number().min(1).max(3000),
  depthFt: z.number().min(1).max(3000),
  color: hexColor.optional(),
  /** Seats, when known: the counter is warned of a number past it (never refused). */
  capacity: z.number().int().min(0).max(100000).nullable().default(null),
});
export type CountBox = z.infer<typeof countBoxSchema>;

export const PLAN_LIMITS = { sizeMin: 3, sizeMax: 1500 } as const;

export const savePlanSchema = z
  .object({
    widthFt: z.number().min(PLAN_LIMITS.sizeMin).max(PLAN_LIMITS.sizeMax),
    depthFt: z.number().min(PLAN_LIMITS.sizeMin).max(PLAN_LIMITS.sizeMax),
    /** How visible the uploaded picture is under the drawing, 0.1 to 1. */
    imageOpacity: z.number().min(0.1).max(1).default(0.6),
    objects: z.array(planObjectSchema).max(PLAN_MAX_OBJECTS),
    boxes: z.array(countBoxSchema).max(PLAN_MAX_BOXES),
    /** The room's walls when it is not a rectangle (corners in feet inside the width x depth rectangle). Left out = keep what is saved; null = a rectangle. */
    outline: z.array(planPointSchema).min(3).max(PLAN_MAX_OUTLINE_POINTS).nullable().optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.outline) {
      const problem = outlineProblem(v.outline, v.widthFt, v.depthFt);
      if (problem) ctx.addIssue({ code: "custom", path: ["outline"], message: problem });
    }
    const seen = new Set<string>();
    v.boxes.forEach((b, i) => {
      if (seen.has(b.id)) ctx.addIssue({ code: "custom", path: ["boxes", i, "id"], message: "Two count boxes share an id." });
      seen.add(b.id);
    });
    const labels = new Set<string>();
    v.boxes.forEach((b, i) => {
      const k = b.label.toLowerCase();
      if (labels.has(k)) ctx.addIssue({ code: "custom", path: ["boxes", i, "label"], message: `Two count boxes are called "${b.label}".` });
      labels.add(k);
    });
  });
export type SavePlanInput = z.infer<typeof savePlanSchema>;

export interface AttendancePlan {
  /** The room (`locations.id`). */
  locationId: string;
  locationName: string;
  building: string;
  widthFt: number;
  depthFt: number;
  imageOpacity: number;
  hasImage: boolean;
  imageWidth: number | null;
  imageHeight: number | null;
  /** Changes with each new picture, so the browser fetches the new one. */
  imageVersion: string | null;
  objects: PlanObject[];
  boxes: CountBox[];
  /** The room's walls when it is not a rectangle; null = the whole width x depth rectangle. */
  outline: PlanPoint[] | null;
  updatedAt: string | null;
}

export const PLAN_IMAGE_MAX_BYTES = 8 * 1024 * 1024;

/** The corners of an object's box with its rotation applied (clockwise, y down). */
export function planObjectCorners(o: Pick<PlanObject, "x" | "y" | "widthFt" | "depthFt" | "rotationDeg">): PlanPoint[] {
  const r = (o.rotationDeg * Math.PI) / 180;
  const cos = Math.cos(r);
  const sin = Math.sin(r);
  const hw = o.widthFt / 2;
  const hd = o.depthFt / 2;
  return [
    [-hw, -hd],
    [hw, -hd],
    [hw, hd],
    [-hw, hd],
  ].map(([lx, ly]) => ({ x: o.x + lx! * cos - ly! * sin, y: o.y + lx! * sin + ly! * cos }));
}

/** The box of a line's points as the object's size, and a chair row's width from its count: what is stored is always consistent. */
export function normalizePlanObject(o: PlanObject): PlanObject {
  if (o.points && PLAN_LINE_TYPES.includes(o.type)) {
    const xs = o.points.map((p) => p.x);
    const ys = o.points.map((p) => p.y);
    return { ...o, widthFt: Math.max(0.01, Math.max(...xs) - Math.min(...xs)), depthFt: Math.max(0.01, Math.max(...ys) - Math.min(...ys)) };
  }
  if (o.type === "chair-row") {
    const d = PLAN_OBJECT_DEFAULTS["chair-row"];
    const count = o.count ?? d.count ?? 8;
    const spacingFt = o.spacingFt ?? d.spacingFt ?? 1.8;
    return { ...o, count, spacingFt, widthFt: Math.round(count * spacingFt * 1000) / 1000 };
  }
  return o;
}


// ---- the room's outline (a room that is not a rectangle) ----

/** Even-odd test: is the point inside the polygon (corners in order, either way round)? */
export function pointInPolygon(poly: readonly PlanPoint[], x: number, y: number): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!;
    const b = poly[j]!;
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

function distToSegment(px: number, py: number, a: PlanPoint, b: PlanPoint): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - a.x) * dx + (py - a.y) * dy) / len2));
  return Math.hypot(px - (a.x + t * dx), py - (a.y + t * dy));
}

/** Inside the polygon, or within `tol` feet of a wall (a person standing against it). */
export function nearOrInPolygon(poly: readonly PlanPoint[], x: number, y: number, tol = 0): boolean {
  if (pointInPolygon(poly, x, y)) return true;
  if (tol <= 0) return false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) if (distToSegment(x, y, poly[j]!, poly[i]!) <= tol) return true;
  return false;
}

function orient(a: PlanPoint, b: PlanPoint, c: PlanPoint): number {
  return (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
}

function segmentsCross(a: PlanPoint, b: PlanPoint, c: PlanPoint, d: PlanPoint): boolean {
  const o1 = orient(a, b, c);
  const o2 = orient(a, b, d);
  const o3 = orient(c, d, a);
  const o4 = orient(c, d, b);
  return o1 * o2 < 0 && o3 * o4 < 0;
}

export function polygonArea(poly: readonly PlanPoint[]): number {
  let a = 0;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) a += (poly[j]!.x + poly[i]!.x) * (poly[j]!.y - poly[i]!.y);
  return Math.abs(a) / 2;
}

/** Why a room outline cannot be used, or null: too few corners, a corner outside the room's rectangle, walls crossing, or no floor. */
export function outlineProblem(poly: readonly PlanPoint[], widthFt: number, depthFt: number): string | null {
  if (poly.length < 3) return "A room outline needs at least 3 corners.";
  if (poly.some((p) => p.x < -0.01 || p.y < -0.01 || p.x > widthFt + 0.01 || p.y > depthFt + 0.01)) return "A corner of the outline is outside the room's width and depth.";
  for (let i = 0; i < poly.length; i++) {
    for (let j = i + 1; j < poly.length; j++) {
      if (j === i + 1 || (i === 0 && j === poly.length - 1)) continue;
      if (segmentsCross(poly[i]!, poly[(i + 1) % poly.length]!, poly[j]!, poly[(j + 1) % poly.length]!)) return "The outline crosses itself.";
    }
  }
  if (polygonArea(poly) < 10) return "The outline has almost no floor.";
  return null;
}

/** Is a point on the floor of the room (the rectangle, or the outline when there is one), allowing `tol` feet at a wall? */
export function onRoomFloor(room: { widthFt: number; depthFt: number; outline: readonly PlanPoint[] | null }, x: number, y: number, tol = 1): boolean {
  if (room.outline) return nearOrInPolygon(room.outline, x, y, tol);
  return x >= -tol && y >= -tol && x <= room.widthFt + tol && y <= room.depthFt + tol;
}

// ---- seats ----

export interface PlanSeat {
  /** The chair's id, or `<row id>#<n>` for the n-th chair of a row of chairs. */
  id: string;
  x: number;
  y: number;
}

/** Every seat of a plan in feet: a chair is one, a row of chairs is `count` (centered on the row, spaced like the drawing). */
export function planSeats(objects: readonly Pick<PlanObject, "id" | "type" | "x" | "y" | "rotationDeg" | "count" | "spacingFt">[]): PlanSeat[] {
  const out: PlanSeat[] = [];
  for (const o of objects) {
    if (o.type === "chair") {
      out.push({ id: o.id, x: o.x, y: o.y });
    } else if (o.type === "chair-row") {
      const n = o.count ?? PLAN_OBJECT_DEFAULTS["chair-row"].count ?? 8;
      const sp = o.spacingFt ?? PLAN_OBJECT_DEFAULTS["chair-row"].spacingFt ?? 1.8;
      const r = (o.rotationDeg * Math.PI) / 180;
      for (let i = 0; i < n; i++) {
        const lx = (i - (n - 1) / 2) * sp;
        out.push({ id: `${o.id}#${i}`, x: o.x + lx * Math.cos(r), y: o.y + lx * Math.sin(r) });
      }
    }
  }
  return out;
}

// ---- counting people under fisheye cameras, and the state of each seat ----

/** How high above the floor the middle of a person is taken to be (standing or seated); the vision service uses the same figure. */
export const PERSON_CENTER_FT = 2.4;
/** Two readings of one person closer than this are one person. */
export const PERSON_MERGE_FT = 1.3;
/** A seat is only judged by a camera that sees it within this angle of straight down: farther out, a person's depth is too uncertain. */
export const SEAT_MAX_ANGLE_DEG = 45;
/** A person within this distance of a seat is sitting in it. */
export const SEAT_MATCH_FT = 1.2;
/** How much the floor around a seat must differ from the empty room (0 to 1) to say something is on it that no person was seen on. */
export const SEAT_CHANGED = 0.06;
/** A camera whose last good reading is older than this many intervals (at least `STALE_MIN_SEC`) no longer says anything about the room. */
export const STALE_INTERVALS = 4;
export const STALE_MIN_SEC = 120;

/** A person on the floor found under a fisheye camera: plan feet, how sure the detector was, where they are in the camera's picture (0 to 1). */
export interface FloorPerson {
  x: number;
  y: number;
  score: number;
  u: number | null;
  v: number | null;
  /** Written at reading time: this camera counts the person (it is the nearest to straight down) and the person is on the floor of the room. */
  own?: boolean;
}

export function fisheyeFresh(cam: { lastReadAt: string | Date | null; lastError: string | null; intervalSec: number; enabled: boolean }, now: Date = new Date()): boolean {
  if (!cam.enabled || cam.lastError || !cam.lastReadAt) return false;
  const at = typeof cam.lastReadAt === "string" ? Date.parse(cam.lastReadAt) : cam.lastReadAt.getTime();
  return now.getTime() - at <= Math.max(STALE_MIN_SEC, STALE_INTERVALS * cam.intervalSec) * 1000;
}

/** The angle off straight down, degrees, at which a camera sees the point `z` feet above the floor. */
export function angleDeg(cam: Pick<Fisheye, "x" | "y" | "heightFt">, x: number, y: number, z: number = PERSON_CENTER_FT): number {
  return (Math.atan2(Math.hypot(x - cam.x, y - cam.y), Math.max(cam.heightFt - z, 0.5)) * 180) / Math.PI;
}

export interface FisheyeCamState {
  id: string;
  fisheye: Fisheye;
}

/**
 * Which camera counts a person: of the cameras that can see the spot, the one nearest to straight down over it (ties go to the lower
 * id). Every camera counts only its own, so a person under two cameras is counted once without the cameras having to agree in time.
 */
export function ownerOf(cams: readonly FisheyeCamState[], x: number, y: number): string | null {
  let best: { id: string; a: number } | null = null;
  for (const c of cams) {
    const a = angleDeg(c.fisheye, x, y);
    if (a > c.fisheye.maxAngleDeg) continue;
    if (!best || a < best.a - 1e-9 || (Math.abs(a - best.a) <= 1e-9 && c.id < best.id)) best = { id: c.id, a };
  }
  return best?.id ?? null;
}

/** Mark each person `own` (this camera counts them) and say how many that is. `others` are the other cameras of the room that are working now. */
export function countFloorPeople(
  people: readonly FloorPerson[],
  confidence: number,
  self: FisheyeCamState,
  others: readonly FisheyeCamState[],
  room: { widthFt: number; depthFt: number; outline: readonly PlanPoint[] | null },
): { count: number; people: FloorPerson[] } {
  const all = [self, ...others.filter((o) => o.id !== self.id)];
  let count = 0;
  const marked = people.map((p) => {
    const own = ownerOf(all, p.x, p.y) === self.id && onRoomFloor(room, p.x, p.y);
    if (own && p.score >= confidence) count++;
    return { ...p, own };
  });
  return { count, people: marked };
}

export type SeatState = "free" | "taken" | "unknown";

export interface SeatCamera {
  id: string;
  fisheye: Fisheye;
  confidence: number;
  /** Only a camera that read recently is asked (see `fisheyeFresh`). */
  people: readonly FloorPerson[];
  /** How much the floor at each seat differs from the empty room, when the camera has an empty-room picture. */
  seatChange: Readonly<Record<string, number>> | null;
}

export interface SeatReading extends PlanSeat {
  state: SeatState;
}

/**
 * The state of each seat from the cameras that are reading now. People seen by several cameras are merged first. A seat is judged by
 * the camera that sees it nearest to straight down, and only within `SEAT_MAX_ANGLE_DEG`; beyond that, or with no camera reading, it is
 * unknown. Each person takes the nearest seat within `SEAT_MATCH_FT` and a seat takes one person. A seat with nobody but with the floor
 * changed from the empty room (a coat, a bag, someone half hidden) is unknown, not free.
 */
export function seatStates(seats: readonly PlanSeat[], cams: readonly SeatCamera[]): SeatReading[] {
  const found: FloorPerson[] = [];
  for (const c of cams) for (const p of c.people) if (p.score >= c.confidence) found.push(p);
  found.sort((a, b) => b.score - a.score);
  const people: FloorPerson[] = [];
  for (const p of found) if (people.every((k) => Math.hypot(p.x - k.x, p.y - k.y) > PERSON_MERGE_FT)) people.push(p);

  const judged = new Map<string, SeatCamera>();
  for (const s of seats) {
    let best: { cam: SeatCamera; a: number } | null = null;
    for (const c of cams) {
      const a = angleDeg(c.fisheye, s.x, s.y, 1.5);
      if (a > Math.min(SEAT_MAX_ANGLE_DEG, c.fisheye.maxAngleDeg)) continue;
      if (!best || a < best.a) best = { cam: c, a };
    }
    if (best) judged.set(s.id, best.cam);
  }
  const pairs: Array<{ seat: number; person: number; d: number }> = [];
  seats.forEach((s, si) => {
    if (!judged.has(s.id)) return;
    people.forEach((p, pi) => {
      const d = Math.hypot(p.x - s.x, p.y - s.y);
      if (d <= SEAT_MATCH_FT) pairs.push({ seat: si, person: pi, d });
    });
  });
  pairs.sort((a, b) => a.d - b.d);
  const seatTaken = new Set<number>();
  const personUsed = new Set<number>();
  for (const p of pairs) {
    if (seatTaken.has(p.seat) || personUsed.has(p.person)) continue;
    seatTaken.add(p.seat);
    personUsed.add(p.person);
  }
  return seats.map((s, i) => {
    const cam = judged.get(s.id);
    if (!cam) return { ...s, state: "unknown" as const };
    if (seatTaken.has(i)) return { ...s, state: "taken" as const };
    const change = cam.seatChange?.[s.id];
    return { ...s, state: change !== undefined && change > SEAT_CHANGED ? ("unknown" as const) : ("free" as const) };
  });
}

export interface RoomSeats {
  locationId: string;
  /** Seats the plan has (chairs and rows of chairs). */
  seats: SeatReading[];
  counts: { free: number; taken: number; unknown: number };
  /** People seen on the floor of the room right now, each counted once (seated or not). */
  people: number;
  cameras: Array<{ id: string; name: string; fresh: boolean; readAt: string | null }>;
  /** The oldest reading in use, so a screen can say how old the picture of the room is. */
  oldestReadAt: string | null;
}

/** What the lens setup alignment answers: the same setups, moved, for the admin to review. Nothing is saved. */
export interface AlignResult {
  cameras: Array<{ cameraId: string; fisheye: Fisheye; moved: boolean; before: number | null; after: number | null; overlapPx: number; note: string }>;
}

// ---- events and recurring series ----

export const ATTENDANCE_MAX_EVENT_MINUTES = 24 * 60;
/** How far ahead a recurring series makes its events. */
export const SERIES_HORIZON_DAYS = 28;

const dateOnly = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date like 2026-12-06.");
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use a time like 10:30.");

export const createAttendanceEventSchema = z
  .object({
    title: z.string().trim().min(1).max(160),
    locationId: z.string().uuid().nullable().default(null),
    startsAt: z.string().datetime({ offset: true }),
    durationMin: z.number().int().min(5).max(ATTENDANCE_MAX_EVENT_MINUTES).default(90),
    notes: z.string().max(2000).default(""),
    /** Read the room's cameras while the event is on. */
    useCameras: z.boolean().default(false),
  })
  .strict();
export type CreateAttendanceEventInput = z.infer<typeof createAttendanceEventSchema>;

export const updateAttendanceEventSchema = z
  .object({
    title: z.string().trim().min(1).max(160).optional(),
    locationId: z.string().uuid().nullable().optional(),
    startsAt: z.string().datetime({ offset: true }).optional(),
    durationMin: z.number().int().min(5).max(ATTENDANCE_MAX_EVENT_MINUTES).optional(),
    notes: z.string().max(2000).optional(),
    useCameras: z.boolean().optional(),
    /** Closing locks the figure in and stops camera reads; reopening undoes it. */
    closed: z.boolean().optional(),
  })
  .strict();
export type UpdateAttendanceEventInput = z.infer<typeof updateAttendanceEventSchema>;

const seriesFields = {
  title: z.string().trim().min(1).max(160),
  locationId: z.string().uuid().nullable().default(null),
  /** ISO weekdays, 1 = Monday .. 7 = Sunday. */
  weekdays: z.array(z.number().int().min(1).max(7)).min(1).max(7),
  startTime: clock,
  durationMin: z.number().int().min(5).max(ATTENDANCE_MAX_EVENT_MINUTES).default(90),
  startsOn: dateOnly,
  endsOn: dateOnly.nullable().default(null),
  useCameras: z.boolean().default(false),
  enabled: z.boolean().default(true),
};

export const createSeriesSchema = z
  .object(seriesFields)
  .strict()
  .refine((v) => v.endsOn === null || v.endsOn >= v.startsOn, { path: ["endsOn"], message: "The end date is before the start date." });
export type CreateSeriesInput = z.infer<typeof createSeriesSchema>;

export const updateSeriesSchema = z
  .object({
    title: seriesFields.title.optional(),
    locationId: z.string().uuid().nullable().optional(),
    weekdays: seriesFields.weekdays.optional(),
    startTime: clock.optional(),
    durationMin: z.number().int().min(5).max(ATTENDANCE_MAX_EVENT_MINUTES).optional(),
    startsOn: dateOnly.optional(),
    endsOn: dateOnly.nullable().optional(),
    useCameras: z.boolean().optional(),
    enabled: z.boolean().optional(),
  })
  .strict();
export type UpdateSeriesInput = z.infer<typeof updateSeriesSchema>;

/**
 * The start of each occurrence of a weekly series between `from` and `until` (inclusive of both days), on the site's
 * clock `tz`. Pure so the job and the tests agree: the job stores one event per returned instant, and an instant that
 * already has an event is skipped by the database's unique index, never duplicated.
 */
export function seriesOccurrences(
  s: { weekdays: readonly number[]; startTime: string; startsOn: string; endsOn: string | null },
  tz: string,
  from: Date,
  until: Date,
): Date[] {
  const [hh, mm] = s.startTime.split(":").map(Number) as [number, number];
  const first = zonedParts(from, tz);
  const out: Date[] = [];
  // Walk calendar days on the wall clock (a day is 23 or 25 hours on a clock change), never in fixed 24 h steps.
  const cursor = new Date(Date.UTC(first.year, first.month - 1, first.day));
  for (let i = 0; i < 400; i++, cursor.setUTCDate(cursor.getUTCDate() + 1)) {
    const y = cursor.getUTCFullYear();
    const m = cursor.getUTCMonth() + 1;
    const d = cursor.getUTCDate();
    const key = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    if (key < s.startsOn) continue;
    if (s.endsOn && key > s.endsOn) break;
    const weekday = ((cursor.getUTCDay() + 6) % 7) + 1;
    if (!s.weekdays.includes(weekday)) continue;
    const at = zonedTimeToUtc(tz, y, m, d, hh, mm);
    if (at.getTime() < from.getTime()) continue;
    if (at.getTime() > until.getTime()) break;
    out.push(at);
  }
  return out;
}

export interface AttendanceSeries {
  id: string;
  title: string;
  locationId: string | null;
  locationName: string | null;
  weekdays: number[];
  startTime: string;
  durationMin: number;
  startsOn: string;
  endsOn: string | null;
  useCameras: boolean;
  enabled: boolean;
  createdAt: string;
}

// ---- counts ----

/** One number typed into one box (or the whole room), at one moment. The latest per box is what the event holds. */
export const enterCountsSchema = z
  .object({
    entries: z
      .array(
        z.object({
          /** A count box of the room's plan; null = the whole room, for a counter with no boxes. */
          boxId: z.string().min(1).max(40).nullable(),
          count: z.number().int().min(0).max(100000),
          note: z.string().max(200).default(""),
        }),
      )
      .min(1)
      .max(PLAN_MAX_BOXES + 1),
  })
  .strict();
export type EnterCountsInput = z.infer<typeof enterCountsSchema>;

export type CountSource = "manual" | "camera";

export interface AttendanceCountEntry {
  id: string;
  eventId: string;
  boxId: string | null;
  boxLabel: string | null;
  source: CountSource;
  cameraId: string | null;
  count: number;
  note: string;
  at: string;
  byName: string | null;
}

export interface EventCountSummary {
  /** The latest manual number of each box, summed (with the whole-room entry, if any, added). Null with none entered. */
  manual: number | null;
  /** The highest sum, over the cameras of the room, of each camera's reading at the same moment. Null with none read. */
  cameraPeak: number | null;
  /** What the dashboard graphs: the manual total when there is one, else the camera peak. */
  figure: number | null;
  figureSource: CountSource | null;
}

/** The figure an event is known by. A person's count beats a camera's: the camera's number stays visible beside it. */
export function eventFigure(manual: number | null, cameraPeak: number | null): EventCountSummary {
  if (manual !== null) return { manual, cameraPeak, figure: manual, figureSource: "manual" };
  if (cameraPeak !== null) return { manual, cameraPeak, figure: cameraPeak, figureSource: "camera" };
  return { manual, cameraPeak, figure: null, figureSource: null };
}

/**
 * The latest number per box out of `entries` (any order), and their sum. A box counted twice is the later number, not both:
 * a counter fixes a mistake by entering the box again.
 */
export function latestPerBox(entries: ReadonlyArray<{ boxId: string | null; count: number; at: string | Date }>): { byBox: Map<string | null, number>; total: number | null } {
  const best = new Map<string | null, { count: number; t: number }>();
  for (const e of entries) {
    const t = typeof e.at === "string" ? Date.parse(e.at) : e.at.getTime();
    const cur = best.get(e.boxId);
    if (!cur || t >= cur.t) best.set(e.boxId, { count: e.count, t });
  }
  if (best.size === 0) return { byBox: new Map(), total: null };
  let total = 0;
  const byBox = new Map<string | null, number>();
  for (const [k, v] of best) {
    byBox.set(k, v.count);
    total += v.count;
  }
  return { byBox, total };
}

/**
 * Peak of the cameras' combined reading. Each camera's reading holds until it is read again, so at any moment the room's
 * number is the sum of every camera's latest reading so far; the peak is the highest that sum reaches.
 */
export function cameraPeak(readings: ReadonlyArray<{ cameraId: string; count: number; at: string | Date }>): number | null {
  if (readings.length === 0) return null;
  const sorted = [...readings].map((r) => ({ ...r, t: typeof r.at === "string" ? Date.parse(r.at) : r.at.getTime() })).sort((a, b) => a.t - b.t);
  const current = new Map<string, number>();
  let peak = 0;
  for (const r of sorted) {
    current.set(r.cameraId, r.count);
    let sum = 0;
    for (const v of current.values()) sum += v;
    if (sum > peak) peak = sum;
  }
  return peak;
}

export interface AttendanceEvent {
  id: string;
  seriesId: string | null;
  title: string;
  locationId: string | null;
  locationName: string | null;
  startsAt: string;
  endsAt: string;
  notes: string;
  useCameras: boolean;
  closed: boolean;
  /** "upcoming", "now" (inside its window), "past". */
  phase: "upcoming" | "now" | "past";
  counts: EventCountSummary;
  /** Boxes counted / boxes the room has, so a counter sees what is left to do. */
  boxesCounted: number;
  boxesTotal: number;
}

export function eventPhase(startsAt: string | Date, endsAt: string | Date, now: Date = new Date()): "upcoming" | "now" | "past" {
  const s = typeof startsAt === "string" ? Date.parse(startsAt) : startsAt.getTime();
  const e = typeof endsAt === "string" ? Date.parse(endsAt) : endsAt.getTime();
  if (now.getTime() < s) return "upcoming";
  return now.getTime() <= e ? "now" : "past";
}

export interface AttendanceEventDetail extends AttendanceEvent {
  /** Every number entered, oldest first: the event's own timeline. */
  entries: AttendanceCountEntry[];
  /** The latest manual number per box id (`""` = the whole room). */
  latest: Record<string, number>;
}

export interface AttendanceDashboardPoint {
  eventId: string;
  title: string;
  seriesId: string | null;
  locationName: string | null;
  startsAt: string;
  figure: number | null;
  manual: number | null;
  cameraPeak: number | null;
}

export interface AttendanceDashboard {
  from: string;
  to: string;
  points: AttendanceDashboardPoint[];
  /** The count boxes' latest numbers for the newest counted event, to show where people sit. */
  summary: { events: number; counted: number; average: number | null; best: { title: string; startsAt: string; figure: number } | null };
}

// ---- cameras ----

export const CAMERA_LIMITS = { intervalMin: 15, intervalMax: 3600, confidenceMin: 0.1, confidenceMax: 0.95 } as const;

/** A polygon in the picture's own fractions (0 to 1), counted only inside it: leaves out the stage, the doors, a TV screen. */
export const cameraZoneSchema = z.array(z.object({ x: z.number().min(0).max(1), y: z.number().min(0).max(1) })).min(3).max(40);
export type CameraZone = z.infer<typeof cameraZoneSchema>;

export const FISHEYE_LENSES = ["equidistant", "equisolid", "stereographic"] as const;
export type FisheyeLens = (typeof FISHEYE_LENSES)[number];

/**
 * A camera on the ceiling looking straight down through a fisheye lens (docs/attendance.md, "Fisheye cameras"). `x`/`y` are where it
 * hangs on the plan (feet), `rotationDeg` how far the picture's top is turned clockwise from the top of the plan; `cx`, `cy` and
 * `radius` place the round image inside the frame (fractions: the center across and down, the radius of the shorter side).
 */
export const fisheyeSchema = z.object({
  x: z.number().min(-3000).max(3000),
  y: z.number().min(-3000).max(3000),
  heightFt: z.number().min(1).max(200),
  rotationDeg: z.number().min(-360).max(360).default(0),
  flip: z.boolean().default(false),
  lens: z.enum(FISHEYE_LENSES).default("equidistant"),
  fovDeg: z.number().min(60).max(240).default(180),
  cx: z.number().min(0).max(1).default(0.5),
  cy: z.number().min(0).max(1).default(0.5),
  radius: z.number().min(0.05).max(1).default(0.5),
  /** How far from straight down the floor is still used; beyond it people are too small and too slanted to trust. */
  maxAngleDeg: z.number().min(5).max(85).default(65),
});
export type Fisheye = z.infer<typeof fisheyeSchema>;

/** What the room-picture preview and apply routes take: each camera's lens setup as typed on the screen, saved or not. */
export const composeBackgroundSchema = z
  .object({
    cameras: z.array(z.object({ cameraId: z.string().uuid(), fisheye: fisheyeSchema })).min(1).max(12),
    /** Preview only: pixels per foot (the apply route picks its own). */
    ppf: z.number().min(0.5).max(12).optional(),
  })
  .strict();
export type ComposeBackgroundInput = z.infer<typeof composeBackgroundSchema>;

const cameraFields = {
  name: z.string().trim().min(1).max(100),
  locationId: z.string().uuid(),
  /**
   * Where the picture comes from, one of two: `sourceUrl`, an rtsp(s):// stream or an http(s):// still-picture address
   * (stored encrypted, never returned), or `unifiCameraId`, a UniFi Protect camera picked from the list the UniFi
   * integration reads (Protect must be switched on in the UniFi settings).
   */
  sourceUrl: z.string().max(2000).default(""),
  unifiCameraId: z.string().trim().max(100).nullable().default(null),
  intervalSec: z.number().int().min(CAMERA_LIMITS.intervalMin).max(CAMERA_LIMITS.intervalMax).default(60),
  confidence: z.number().min(CAMERA_LIMITS.confidenceMin).max(CAMERA_LIMITS.confidenceMax).default(0.4),
  zone: cameraZoneSchema.nullable().default(null),
  /** Set for a ceiling fisheye camera: where it hangs and what its lens does, so its picture can be flattened onto the plan. */
  fisheye: fisheyeSchema.nullable().default(null),
  /** Off = never read, even during an event. A camera is only read while an event that uses cameras is on in its room. */
  enabled: z.boolean().default(true),
};

export const SAVED_CAMERA_URL = "[saved]";

export function cameraUrlProblem(raw: string): string | null {
  const text = raw.trim();
  if (!text) return "An address is needed.";
  if (text.length > 2000) return "The address is too long.";
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    return "That is not an address.";
  }
  if (!["rtsp:", "rtsps:", "http:", "https:"].includes(u.protocol)) return "The address must start with rtsp://, rtsps://, http:// or https://.";
  const host = u.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost")) return "That address is not allowed.";
  if (!host.includes(".") && !host.includes(":")) return "Use the camera's full host name or its address.";
  return null;
}

export const createCameraSchema = z
  .object(cameraFields)
  .strict()
  .superRefine((v, ctx) => {
    if (v.unifiCameraId) {
      if (v.sourceUrl) ctx.addIssue({ code: "custom", path: ["sourceUrl"], message: "Give a UniFi camera or an address, not both." });
      return;
    }
    const p = cameraUrlProblem(v.sourceUrl);
    if (p) ctx.addIssue({ code: "custom", path: ["sourceUrl"], message: p });
  });
export type CreateCameraInput = z.infer<typeof createCameraSchema>;

export const updateCameraSchema = z
  .object({
    name: cameraFields.name.optional(),
    locationId: z.string().uuid().optional(),
    sourceUrl: z.string().max(2000).optional(),
    unifiCameraId: z.string().trim().max(100).nullable().optional(),
    // unwrap(): a default inside .optional() still applies in Zod 4 and would reset the stored value (partial-update.ts).
    intervalSec: cameraFields.intervalSec.unwrap().optional(),
    confidence: cameraFields.confidence.unwrap().optional(),
    zone: cameraZoneSchema.nullable().optional(),
    fisheye: fisheyeSchema.nullable().optional(),
    enabled: z.boolean().optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    if (v.sourceUrl !== undefined && v.sourceUrl !== SAVED_CAMERA_URL) {
      const p = cameraUrlProblem(v.sourceUrl);
      if (p) ctx.addIssue({ code: "custom", path: ["sourceUrl"], message: p });
    }
  });
export type UpdateCameraInput = z.infer<typeof updateCameraSchema>;

/** One detected person: a box in fractions of the picture, and how sure the detector was. */
export interface Detection {
  x: number;
  y: number;
  w: number;
  h: number;
  score: number;
}

export interface AttendanceCamera {
  id: string;
  name: string;
  locationId: string;
  locationName: string;
  hasSourceUrl: boolean;
  /** Set when the picture comes from UniFi Protect. */
  unifiCameraId: string | null;
  intervalSec: number;
  confidence: number;
  zone: CameraZone | null;
  fisheye: Fisheye | null;
  enabled: boolean;
  /** The last reading, or null before any. */
  lastCount: number | null;
  lastReadAt: string | null;
  lastError: string | null;
  hasPicture: boolean;
  detections: Detection[];
  /** A fisheye camera's last reading in plan feet (each person once per camera; see `FloorPerson.own`). */
  people: FloorPerson[];
  /** An empty-room picture is kept (seat changes are judged against it). */
  hasReference: boolean;
  referenceAt: string | null;
}

/** Is a point (fractions) inside the zone polygon? Even-odd rule. A null zone is everywhere. */
export function insideZone(zone: CameraZone | null, x: number, y: number): boolean {
  if (!zone) return true;
  let inside = false;
  for (let i = 0, j = zone.length - 1; i < zone.length; j = i++) {
    const a = zone[i]!;
    const b = zone[j]!;
    if (a.y > y !== b.y > y && x < ((b.x - a.x) * (y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

/**
 * People counted in one picture: detections at or over `confidence` whose FEET (bottom middle of the box) are in the zone.
 * The feet, not the center, because a person standing behind the zone's edge has a head inside it.
 */
export function countDetections(detections: readonly Detection[], confidence: number, zone: CameraZone | null): number {
  let n = 0;
  for (const d of detections) {
    if (d.score < confidence) continue;
    if (insideZone(zone, d.x + d.w / 2, d.y + d.h)) n++;
  }
  return n;
}
