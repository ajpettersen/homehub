-- Recess on the wall screen's forecast (Settings → Calendar & weather → Recess
-- weather): an optional second recess time, and a way to say "no recess" so
-- the 11:30 default doesn't come back after a parent turns it off.
-- Additive only. Safe to run twice.
ALTER TABLE "kiosk_school_settings" ADD COLUMN IF NOT EXISTS "recess2_label" text;
ALTER TABLE "kiosk_school_settings" ADD COLUMN IF NOT EXISTS "recess2_time" text;
ALTER TABLE "kiosk_school_settings" ADD COLUMN IF NOT EXISTS "recess_off" boolean NOT NULL DEFAULT false;
