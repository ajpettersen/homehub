-- School morning starts a set number of minutes before the first morning
-- departure (Settings → Wall screen → School morning, "Start ___ minutes
-- before the bus", 15–180; the owner's ask, 2026-12-15), or at the kids'
-- Hatch wake-up if that's earlier. Null: the older clock time (start_time,
-- kept and still honoured), else 60 minutes. Additive only. Safe to run twice.
ALTER TABLE "kiosk_school_morning_settings" ADD COLUMN IF NOT EXISTS "start_lead_min" integer;
DO $$ BEGIN
  ALTER TABLE "kiosk_school_morning_settings" ADD CONSTRAINT "kiosk_school_morning_settings_start_lead_min_check"
    CHECK ("start_lead_min" IS NULL OR ("start_lead_min" BETWEEN 15 AND 180 AND "start_lead_min" % 5 = 0));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
