-- Signage: a schedule entry plays one or more screen + playlist pairs. The entry keeps the first pair in its own columns too,
-- so the previous release still reads it; an entry with no item rows is read from those columns (the signage-schedule-adopt job
-- gives it rows).
CREATE TABLE IF NOT EXISTS "signage_schedule_items" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "schedule_id" uuid NOT NULL REFERENCES "signage_schedules"("id") ON DELETE CASCADE,
  "position" integer DEFAULT 0 NOT NULL,
  "target_type" text NOT NULL,
  "target_id" uuid,
  "playlist_id" uuid NOT NULL REFERENCES "signage_playlists"("id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "signage_schedule_items_schedule_idx" ON "signage_schedule_items" ("schedule_id", "position");
CREATE INDEX IF NOT EXISTS "signage_schedule_items_target_idx" ON "signage_schedule_items" ("target_type", "target_id");
