-- The screen check (docs/signage.md "Screen checks"): the set of problems already announced for a Pi, so a notice is sent once
-- per change and never twice by two nodes.
ALTER TABLE "signage_devices" ADD COLUMN IF NOT EXISTS "check_alerted" text;
