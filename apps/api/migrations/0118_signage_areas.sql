-- Signage: folders for playlists, and areas a view-only group may change (screens, screen groups, playlist and media folders).
-- The previous release never reads either: to it such a group can still only view.
CREATE TABLE IF NOT EXISTS "signage_playlist_folders" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "name" text NOT NULL,
  "parent_id" uuid REFERENCES "signage_playlist_folders"("id"),
  "created_at" timestamp DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "signage_playlist_folders_parent_idx" ON "signage_playlist_folders" ("parent_id");
ALTER TABLE "signage_playlists" ADD COLUMN IF NOT EXISTS "folder_id" uuid REFERENCES "signage_playlist_folders"("id") ON DELETE SET NULL;
CREATE TABLE IF NOT EXISTS "signage_access" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "group_id" uuid NOT NULL REFERENCES "groups"("id") ON DELETE CASCADE,
  "target_type" text NOT NULL,
  "target_id" uuid NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "signage_access_group_target_idx" ON "signage_access" ("group_id", "target_type", "target_id");
CREATE INDEX IF NOT EXISTS "signage_access_target_idx" ON "signage_access" ("target_type", "target_id");
