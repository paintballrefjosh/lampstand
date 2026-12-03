-- Folders in the signage media library, and playlist items that name a folder (docs/signage.md "Media folders").
-- Additive: media_id loses its NOT NULL because a folder item has none; the previous release skips such a row.
CREATE TABLE IF NOT EXISTS "signage_folders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"parent_id" uuid REFERENCES "signage_folders"("id"),
	"created_at" timestamp DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "signage_folders_parent_idx" ON "signage_folders" ("parent_id");
--> statement-breakpoint
ALTER TABLE "signage_media" ADD COLUMN IF NOT EXISTS "folder_id" uuid REFERENCES "signage_folders"("id") ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE "signage_playlist_items" ADD COLUMN IF NOT EXISTS "folder_id" uuid REFERENCES "signage_folders"("id") ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE "signage_playlist_items" ALTER COLUMN "media_id" DROP NOT NULL;
