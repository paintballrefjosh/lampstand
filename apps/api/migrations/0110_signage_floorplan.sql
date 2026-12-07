-- Signage floor plan (docs/signage.md "Floor plan"): buildings, their floors (a picture each, an attachment of parent type
-- signage_floor) and where each screen sits on a floor. All new tables, so the previous release is unaffected.
CREATE TABLE IF NOT EXISTS "signage_buildings" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "name" text NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL
);
CREATE TABLE IF NOT EXISTS "signage_floors" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "building_id" uuid NOT NULL REFERENCES "signage_buildings"("id") ON DELETE CASCADE,
  "name" text NOT NULL,
  "position" integer DEFAULT 0 NOT NULL,
  "image_attachment_id" uuid,
  "image_width" integer,
  "image_height" integer,
  "created_at" timestamp DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "signage_floors_building_idx" ON "signage_floors" ("building_id");
CREATE TABLE IF NOT EXISTS "signage_floor_screens" (
  "screen_id" uuid PRIMARY KEY NOT NULL REFERENCES "signage_screens"("id") ON DELETE CASCADE,
  "floor_id" uuid NOT NULL REFERENCES "signage_floors"("id") ON DELETE CASCADE,
  "x" real NOT NULL,
  "y" real NOT NULL
);
CREATE INDEX IF NOT EXISTS "signage_floor_screens_floor_idx" ON "signage_floor_screens" ("floor_id");
