import { pgTable, text, boolean, timestamp, uuid, integer, real, jsonb, index, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { users } from "./users";
import { locations } from "./assets";
import type { CameraZone, CountBox, Detection, Fisheye, FloorPerson, PlanObject, PlanPoint } from "@lampstand/shared";

/**
 * Attendance (docs/attendance.md). `attendance_plans` is one drawing per room (`objects`, `boxes` as JSON the editor saves
 * whole; the picture under it is an attachment of parent type `attendance_plan`). Events come from a person or from a weekly
 * series; `camera_peak` is kept on the event so the camera readings can be pruned without losing the figure. Camera columns
 * from `claimed_until` down are written by the `attendance-camera-reads` job (volatile in the backup registry).
 */
export const attendancePlans = pgTable("attendance_plans", {
  locationId: uuid("location_id")
    .primaryKey()
    .references(() => locations.id, { onDelete: "cascade" }),
  widthFt: real("width_ft").notNull().default(200),
  depthFt: real("depth_ft").notNull().default(150),
  imageAttachmentId: uuid("image_attachment_id"),
  imageWidth: integer("image_width"),
  imageHeight: integer("image_height"),
  imageOpacity: real("image_opacity").notNull().default(0.6),
  objects: jsonb("objects").$type<PlanObject[]>().notNull().default(sql`'[]'::jsonb`),
  boxes: jsonb("boxes").$type<CountBox[]>().notNull().default(sql`'[]'::jsonb`),
  outline: jsonb("outline").$type<PlanPoint[] | null>(),
  updatedBy: uuid("updated_by").references(() => users.id, { onDelete: "set null" }),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const attendanceSeries = pgTable("attendance_series", {
  id: uuid("id").defaultRandom().primaryKey(),
  title: text("title").notNull(),
  locationId: uuid("location_id").references(() => locations.id, { onDelete: "set null" }),
  weekdays: jsonb("weekdays").$type<number[]>().notNull().default(sql`'[]'::jsonb`),
  startTime: text("start_time").notNull(),
  durationMin: integer("duration_min").notNull().default(90),
  startsOn: text("starts_on").notNull(),
  endsOn: text("ends_on"),
  useCameras: boolean("use_cameras").notNull().default(false),
  enabled: boolean("enabled").notNull().default(true),
  createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const attendanceEvents = pgTable(
  "attendance_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    seriesId: uuid("series_id").references(() => attendanceSeries.id, { onDelete: "set null" }),
    title: text("title").notNull(),
    locationId: uuid("location_id").references(() => locations.id, { onDelete: "set null" }),
    startsAt: timestamp("starts_at").notNull(),
    endsAt: timestamp("ends_at").notNull(),
    notes: text("notes").notNull().default(""),
    useCameras: boolean("use_cameras").notNull().default(false),
    closed: boolean("closed").notNull().default(false),
    cameraPeak: integer("camera_peak"),
    createdBy: uuid("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => ({
    startsIdx: index("attendance_events_starts_idx").on(t.startsAt),
    seriesStartIdx: uniqueIndex("attendance_events_series_start_idx").on(t.seriesId, t.startsAt).where(sql`series_id IS NOT NULL`),
  }),
);

export const attendanceCameras = pgTable("attendance_cameras", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
  locationId: uuid("location_id")
    .notNull()
    .references(() => locations.id, { onDelete: "cascade" }),
  sourceUrlEnc: text("source_url_enc"),
  unifiCameraId: text("unifi_camera_id"),
  intervalSec: integer("interval_sec").notNull().default(60),
  confidence: real("confidence").notNull().default(0.4),
  zone: jsonb("zone").$type<CameraZone | null>(),
  fisheye: jsonb("fisheye").$type<Fisheye | null>(),
  enabled: boolean("enabled").notNull().default(true),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  claimedUntil: timestamp("claimed_until"),
  nextReadAt: timestamp("next_read_at"),
  lastCount: integer("last_count"),
  lastReadAt: timestamp("last_read_at"),
  lastError: text("last_error"),
  detections: jsonb("detections").$type<Detection[] | null>(),
  /** A fisheye camera's last reading: people in plan feet, and how much each seat differs from the empty-room picture. */
  people: jsonb("people").$type<FloorPerson[] | null>(),
  seatChange: jsonb("seat_change").$type<Record<string, number> | null>(),
});

export const attendanceCounts = pgTable(
  "attendance_counts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    eventId: uuid("event_id")
      .notNull()
      .references(() => attendanceEvents.id, { onDelete: "cascade" }),
    boxId: text("box_id"),
    source: text("source").notNull().default("manual"),
    cameraId: uuid("camera_id").references(() => attendanceCameras.id, { onDelete: "set null" }),
    count: integer("count").notNull(),
    note: text("note").notNull().default(""),
    at: timestamp("at").notNull().defaultNow(),
    byUserId: uuid("by_user_id").references(() => users.id, { onDelete: "set null" }),
  },
  (t) => ({ eventIdx: index("attendance_counts_event_idx").on(t.eventId, t.at) }),
);

export const attendanceCameraPictures = pgTable("attendance_camera_pictures", {
  cameraId: uuid("camera_id")
    .primaryKey()
    .references(() => attendanceCameras.id, { onDelete: "cascade" }),
  jpegB64: text("jpeg_b64").notNull(),
  takenAt: timestamp("taken_at").notNull().defaultNow(),
  /** The picture of the empty room that seat changes are judged against (kept apart from the latest picture, which each reading replaces). */
  referenceB64: text("reference_b64"),
  referenceAt: timestamp("reference_at"),
});
