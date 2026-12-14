-- The wall tablet's battery temperature (the HomeHub wall screen app reports
-- it through the page) and the heat alert it can raise for parents. One row
-- per household: only the latest reading and the alert's state are kept, no
-- history. warn_f is the temperature a parent picks in Settings → Wall screen
-- → Tablet heat (default 113 °F); the alert clears 2 °F below it.
-- New table, additive only. Safe to run twice.
CREATE TABLE IF NOT EXISTS "kiosk_tablet_battery" (
  "household_id" integer PRIMARY KEY REFERENCES "households"("id") ON DELETE CASCADE,
  "warn_f" integer NOT NULL DEFAULT 113
    CONSTRAINT "kiosk_tablet_battery_warn_f_check" CHECK ("warn_f" BETWEEN 104 AND 122),
  "temperature_f" real
    CONSTRAINT "kiosk_tablet_battery_temperature_f_check" CHECK ("temperature_f" IS NULL OR "temperature_f" BETWEEN -4 AND 158),
  "percent" smallint
    CONSTRAINT "kiosk_tablet_battery_percent_check" CHECK ("percent" IS NULL OR "percent" BETWEEN 0 AND 100),
  "charging" text
    CONSTRAINT "kiosk_tablet_battery_charging_check" CHECK ("charging" IS NULL OR "charging" IN ('charging', 'full', 'not_charging', 'on_battery')),
  "reported_at" timestamp with time zone,
  -- When the reading first reached warn_f this time (the alert waits for it to stay there).
  "hot_since" timestamp with time zone,
  -- While the alert is up: when readings first went below the clear point (it clears after 2 minutes of that).
  "cool_since" timestamp with time zone,
  -- The alert: up while alert_started_at is set; alert_cleared_at is the last time one went away.
  "alert_started_at" timestamp with time zone,
  "alert_peak_f" real,
  "alert_cleared_at" timestamp with time zone,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
-- For a database that ran an earlier draft of this file.
ALTER TABLE "kiosk_tablet_battery" ADD COLUMN IF NOT EXISTS "cool_since" timestamp with time zone;
