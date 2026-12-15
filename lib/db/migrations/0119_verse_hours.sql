-- The verse of the day shows from the end of the wall screen's night clock
-- (6 AM) for a number of hours a parent picks (Settings → Wall screen → Verse
-- of the day, "Show for N hours", 1–12; the owner's ask, 2026-12-15). Null:
-- 3 hours, the default, which is also what the screen does before this runs.
-- Additive only. Safe to run twice.
ALTER TABLE "kiosk_ticker_settings" ADD COLUMN IF NOT EXISTS "verse_hours" integer;
DO $$ BEGIN
  ALTER TABLE "kiosk_ticker_settings" ADD CONSTRAINT "kiosk_ticker_settings_verse_hours_check"
    CHECK ("verse_hours" IS NULL OR "verse_hours" BETWEEN 1 AND 12);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
