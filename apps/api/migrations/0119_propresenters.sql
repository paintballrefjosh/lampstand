-- Several ProPresenter computers, and which one a screen's live feed timer is on. The previous release reads neither: it goes on
-- with the propresenter.* settings, which the `propresenter-adopt` job copies into the first row.
CREATE TABLE IF NOT EXISTS "propresenters" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "name" text NOT NULL,
  "host" text NOT NULL,
  "port" integer DEFAULT 1025 NOT NULL,
  "password_enc" text,
  "location_id" uuid REFERENCES "locations"("id") ON DELETE SET NULL,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "updated_at" timestamp DEFAULT now() NOT NULL,
  CONSTRAINT "propresenters_name_unique" UNIQUE("name")
);
--> statement-breakpoint
ALTER TABLE "signage_screens" ADD COLUMN IF NOT EXISTS "live_propresenter_id" uuid REFERENCES "propresenters"("id") ON DELETE SET NULL;
