-- When someone last signed in (a new browser session was first seen) and when they last used the site (a
-- heartbeat from a page they were interacting with). Shown to admins in the users table and counted for
-- "N users online". Additive: older code ignores the columns. No backfill: CockroachDB cannot read a column
-- added in the same transaction, so existing accounts show "never" until their next sign-in or visit.
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "last_login_at" timestamp;--> statement-breakpoint
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "last_active_at" timestamp;
