CREATE TABLE IF NOT EXISTS "infra_host_layouts" (
	"user_id" uuid PRIMARY KEY NOT NULL REFERENCES "users"("id") ON DELETE CASCADE,
	"layout" jsonb NOT NULL,
	"updated_at" timestamp DEFAULT now() NOT NULL
);
