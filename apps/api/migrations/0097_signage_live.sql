ALTER TABLE "signage_screens" ADD COLUMN IF NOT EXISTS "live_input" text;--> statement-breakpoint
ALTER TABLE "signage_screens" ADD COLUMN IF NOT EXISTS "live_timer_uuid" text;--> statement-breakpoint
ALTER TABLE "signage_screens" ADD COLUMN IF NOT EXISTS "live_timer_name" text;--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "signage_live_states" (
	"screen_id" uuid PRIMARY KEY NOT NULL REFERENCES "signage_screens"("id") ON DELETE cascade,
	"target" text DEFAULT 'slides' NOT NULL,
	"reason" text DEFAULT '' NOT NULL,
	"timer_running" boolean,
	"live_since" timestamp,
	"seq" integer DEFAULT 0 NOT NULL,
	"applied_seq" integer DEFAULT 0 NOT NULL,
	"decided_at" timestamp DEFAULT now() NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"retry_at" timestamp,
	"claimed_until" timestamp,
	"last_at" timestamp,
	"last_target" text,
	"last_reason" text,
	"last_ok" boolean,
	"last_message" text
);
