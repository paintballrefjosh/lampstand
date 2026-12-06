-- Livestream destinations (docs/livestreams.md): a stream goes to several platforms and shares one schedule and one set of
-- settings. The platform and runtime columns on "livestreams" stay for the previous release and are no longer written.
CREATE TABLE IF NOT EXISTS "livestream_destinations" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "livestream_id" uuid NOT NULL REFERENCES "livestreams"("id") ON DELETE CASCADE,
  "position" integer DEFAULT 0 NOT NULL,
  "label" text DEFAULT '' NOT NULL,
  "platform" text NOT NULL,
  "access" text DEFAULT 'public' NOT NULL,
  "page_url" text DEFAULT '' NOT NULL,
  "stream_url_enc" text,
  "platform_ref" text DEFAULT '' NOT NULL,
  "created_at" timestamp DEFAULT now() NOT NULL,
  "status_checked_at" timestamp,
  "sampled_at" timestamp,
  "next_sample_at" timestamp,
  "claimed_until" timestamp,
  "state" text DEFAULT 'unknown' NOT NULL,
  "live" boolean,
  "viewers" integer,
  "live_title" text,
  "live_started_at" timestamp,
  "source" text,
  "platform_status" text,
  "last_error" text,
  "last_sample" jsonb,
  "sample_problems" jsonb,
  "prev_sample_problems" jsonb,
  "offline_streak" integer DEFAULT 0 NOT NULL,
  "unreachable_streak" integer DEFAULT 0 NOT NULL,
  "problems" jsonb,
  "problem_since" timestamp,
  "alerted_problem" text DEFAULT '' NOT NULL
);
CREATE INDEX IF NOT EXISTS "livestream_destinations_stream_idx" ON "livestream_destinations" ("livestream_id", "position");

CREATE TABLE IF NOT EXISTS "livestream_pictures" (
  "destination_id" uuid PRIMARY KEY NOT NULL REFERENCES "livestream_destinations"("id") ON DELETE CASCADE,
  "jpeg_b64" text NOT NULL,
  "taken_at" timestamp DEFAULT now() NOT NULL
);

-- No data is copied here (CockroachDB cannot write a table created in the same transaction): the `livestream-adopt` job turns
-- every stream that has no destination yet into one destination with the stream's own id, with its picture.
ALTER TABLE "livestream_checks" ADD COLUMN IF NOT EXISTS "destination_id" uuid REFERENCES "livestream_destinations"("id") ON DELETE CASCADE;
ALTER TABLE "livestreams" ALTER COLUMN "platform" SET DEFAULT 'other';
