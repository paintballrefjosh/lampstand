-- Sound from videos and per-screen volume (docs/signage.md "Sound"): whether a stored video has a soundtrack, whether an item plays it,
-- and each screen's volume and mute. All additive; a video stored before this has no sound until it is uploaded again.
ALTER TABLE "signage_media" ADD COLUMN IF NOT EXISTS "has_audio" boolean DEFAULT false NOT NULL;
ALTER TABLE "signage_playlist_items" ADD COLUMN IF NOT EXISTS "sound" boolean DEFAULT false NOT NULL;
ALTER TABLE "signage_screens" ADD COLUMN IF NOT EXISTS "volume" integer DEFAULT 100 NOT NULL;
ALTER TABLE "signage_screens" ADD COLUMN IF NOT EXISTS "muted" boolean DEFAULT false NOT NULL;
