CREATE TABLE IF NOT EXISTS "infra_layouts" (
	"user_id" uuid PRIMARY KEY NOT NULL REFERENCES "public"."users"("id") ON DELETE cascade,
	"layout" jsonb NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
