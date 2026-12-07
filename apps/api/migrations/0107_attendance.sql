-- Attendance (docs/attendance.md): a floor plan per room with its count boxes, events (one-off or made by a weekly series),
-- the numbers counted, and the cameras that read the room. Additive: older code ignores the new tables.
CREATE TABLE IF NOT EXISTS "attendance_plans" (
  "location_id" uuid PRIMARY KEY NOT NULL REFERENCES "locations"("id") ON DELETE CASCADE,
  "width_ft" real DEFAULT 200 NOT NULL,
  "depth_ft" real DEFAULT 150 NOT NULL,
  "image_attachment_id" uuid,
  "image_width" integer,
  "image_height" integer,
  "image_opacity" real DEFAULT 0.6 NOT NULL,
  "objects" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "boxes" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "outline" jsonb,
  "updated_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "attendance_series" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "title" text NOT NULL,
  "location_id" uuid REFERENCES "locations"("id") ON DELETE SET NULL,
  "weekdays" jsonb DEFAULT '[]'::jsonb NOT NULL,
  "start_time" text NOT NULL,
  "duration_min" integer DEFAULT 90 NOT NULL,
  "starts_on" text NOT NULL,
  "ends_on" text,
  "use_cameras" boolean DEFAULT false NOT NULL,
  "enabled" boolean DEFAULT true NOT NULL,
  "created_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "attendance_events" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "series_id" uuid REFERENCES "attendance_series"("id") ON DELETE SET NULL,
  "title" text NOT NULL,
  "location_id" uuid REFERENCES "locations"("id") ON DELETE SET NULL,
  "starts_at" timestamp NOT NULL,
  "ends_at" timestamp NOT NULL,
  "notes" text DEFAULT '' NOT NULL,
  "use_cameras" boolean DEFAULT false NOT NULL,
  "closed" boolean DEFAULT false NOT NULL,
  "camera_peak" integer,
  "created_by" uuid REFERENCES "users"("id") ON DELETE SET NULL,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "attendance_events_starts_idx" ON "attendance_events" ("starts_at");
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "attendance_events_series_start_idx" ON "attendance_events" ("series_id", "starts_at") WHERE "series_id" IS NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "attendance_cameras" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "name" text NOT NULL,
  "location_id" uuid NOT NULL REFERENCES "locations"("id") ON DELETE CASCADE,
  "source_url_enc" text,
  "unifi_camera_id" text,
  "interval_sec" integer DEFAULT 60 NOT NULL,
  "confidence" real DEFAULT 0.4 NOT NULL,
  "zone" jsonb,
  "fisheye" jsonb,
  "enabled" boolean DEFAULT true NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "claimed_until" timestamp,
  "next_read_at" timestamp,
  "last_count" integer,
  "last_read_at" timestamp,
  "last_error" text,
  "detections" jsonb,
  "people" jsonb,
  "seat_change" jsonb
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "attendance_counts" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "event_id" uuid NOT NULL REFERENCES "attendance_events"("id") ON DELETE CASCADE,
  "box_id" text,
  "source" text DEFAULT 'manual' NOT NULL,
  "camera_id" uuid REFERENCES "attendance_cameras"("id") ON DELETE SET NULL,
  "count" integer NOT NULL,
  "note" text DEFAULT '' NOT NULL,
  "at" timestamp DEFAULT now() NOT NULL,
  "by_user_id" uuid REFERENCES "users"("id") ON DELETE SET NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "attendance_counts_event_idx" ON "attendance_counts" ("event_id", "at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "attendance_camera_pictures" (
  "camera_id" uuid PRIMARY KEY NOT NULL REFERENCES "attendance_cameras"("id") ON DELETE CASCADE,
  "jpeg_b64" text NOT NULL,
  "taken_at" timestamp DEFAULT now() NOT NULL,
  "reference_b64" text,
  "reference_at" timestamp
);
