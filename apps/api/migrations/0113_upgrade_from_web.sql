CREATE TABLE IF NOT EXISTS "upgrade_agents" (
  "node_id" text PRIMARY KEY NOT NULL,
  "report" jsonb,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "upgrade_rollouts" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "kind" text NOT NULL,
  "target_commit" text,
  "previous_commit" text,
  "state" text DEFAULT 'queued' NOT NULL,
  "requested_by" uuid REFERENCES "users"("id") ON DELETE set null,
  "open_marker" text DEFAULT 'open',
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "upgrade_rollouts_open_idx" ON "upgrade_rollouts" ("open_marker");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "upgrade_rollouts_created_idx" ON "upgrade_rollouts" ("created_at");
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "upgrade_steps" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "rollout_id" uuid NOT NULL REFERENCES "upgrade_rollouts"("id") ON DELETE cascade,
  "node_id" text NOT NULL,
  "state" text DEFAULT 'queued' NOT NULL,
  "phase" text,
  "exit_code" integer,
  "log" text DEFAULT '' NOT NULL,
  "started_at" timestamp with time zone,
  "finished_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "upgrade_steps_rollout_idx" ON "upgrade_steps" ("rollout_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "upgrade_steps_node_idx" ON "upgrade_steps" ("node_id", "state");
