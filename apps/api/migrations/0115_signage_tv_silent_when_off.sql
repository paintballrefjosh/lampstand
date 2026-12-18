-- Signage: a TV that answers nothing while it is off (some only take the on command): no answer means off.
ALTER TABLE "signage_screens" ADD COLUMN IF NOT EXISTS "tv_silent_when_off" boolean DEFAULT false NOT NULL;
