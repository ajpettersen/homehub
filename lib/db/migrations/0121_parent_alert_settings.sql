-- Phone alerts for parents (Settings → Notifications → What to tell me):
-- each parent's own switches per kind and quiet hours. A new table only,
-- additive; running it twice is harmless.
--
-- No row means the defaults: broken connections, wall tablet heat and
-- thermostat alerts on; the doorbell and kids' asks off; quiet hours
-- 22:00–06:30 on the household's clock. Thermostat alerts ignore quiet hours
-- (a freezing cabin matters at night). What was sent is kept in the existing
-- notification_delivery table (kinds "parent.*"), so nothing repeats.
CREATE TABLE IF NOT EXISTS "parent_alert_settings" (
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "member_id" integer NOT NULL REFERENCES "family_members"("id") ON DELETE CASCADE,
  "connections" boolean NOT NULL DEFAULT true,
  "tablet_heat" boolean NOT NULL DEFAULT true,
  "thermostats" boolean NOT NULL DEFAULT true,
  "doorbell" boolean NOT NULL DEFAULT false,
  "kids_asks" boolean NOT NULL DEFAULT false,
  "quiet_hours" boolean NOT NULL DEFAULT true,
  "quiet_start" text NOT NULL DEFAULT '22:00'
    CONSTRAINT "parent_alert_settings_quiet_start_check" CHECK ("quiet_start" ~ '^(?:[01][0-9]|2[0-3]):[0-5][0-9]$'),
  "quiet_end" text NOT NULL DEFAULT '06:30'
    CONSTRAINT "parent_alert_settings_quiet_end_check" CHECK ("quiet_end" ~ '^(?:[01][0-9]|2[0-3]):[0-5][0-9]$'),
  -- The browser's own zone when the parent last saved; null = the household's.
  "timezone" text,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("household_id", "member_id")
);
