-- Settings → Voice → "Homie can say when cabin guests arrive". On by default
-- (AJ chose to keep it, 2026-12-15). Off: voice answers "I can't share that
-- here." for rental guests' dates (the household_info cabin_stays read and
-- the free guest-question pattern). Additive; until it's applied the server
-- reads the default (on) and saving the switch says it needs this.
ALTER TABLE "kiosk_voice_settings" ADD COLUMN IF NOT EXISTS "guest_arrivals" boolean NOT NULL DEFAULT true;
