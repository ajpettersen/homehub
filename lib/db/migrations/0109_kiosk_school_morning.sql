-- The wall screen's School morning view (components/kiosk/KioskSchoolMorningView.tsx,
-- lib/schoolMorningSettings.ts). On school days it replaces Home from the
-- kids' first Hatch wake-up (or this start time, or an hour before the
-- morning departure) until the departure has gone. A household admin turns
-- it off or sets the start time in Settings → Wall screen → School morning.
-- No row means on, with no start time of its own.
-- New table, additive only. Safe to run twice.
CREATE TABLE IF NOT EXISTS "kiosk_school_morning_settings" (
  "household_id" integer PRIMARY KEY REFERENCES "households"("id") ON DELETE CASCADE,
  "enabled" boolean NOT NULL DEFAULT true,
  "start_time" text
    CONSTRAINT "kiosk_school_morning_settings_start_time_check" CHECK ("start_time" IS NULL OR "start_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
