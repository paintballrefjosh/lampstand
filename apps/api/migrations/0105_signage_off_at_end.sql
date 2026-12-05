-- A schedule entry can switch the TVs off when it ends (docs/signage.md section 9).
ALTER TABLE "signage_schedules" ADD COLUMN IF NOT EXISTS "off_at_end" boolean DEFAULT false NOT NULL;
