-- Home check reminders (api-server lib/homeCheckReminders.ts). A parent picks
-- how often a home is due for its photo check-up (every 1, 3, 6 or 12
-- months); HomeHub then shows a row on Home and sends parents one phone
-- alert each time it comes due, counted from the home's last finished check.
-- Additive: one new table and one new column. Before this runs no home has a
-- reminder and the card shows no picker.
--
-- home_check_reminders: one row per home that has a reminder (no row =
-- never). `created_at` is where the count starts for a home that has no
-- finished check yet.
--
-- parent_alert_settings.home_checks: each parent's own switch for the phone
-- alert (Settings → Notifications → What to tell me), on by default. Only if
-- 0121 is in.
-- Safe to run twice.

CREATE TABLE IF NOT EXISTS "home_check_reminders" (
  "property_id" integer PRIMARY KEY REFERENCES "properties"("id") ON DELETE CASCADE,
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "every_months" integer NOT NULL CHECK ("every_months" IN (1, 3, 6, 12)),
  "set_by" text NOT NULL,
  "created_at" timestamptz NOT NULL DEFAULT now(),
  "updated_at" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "home_check_reminders_household_idx" ON "home_check_reminders" ("household_id");

DO $$
BEGIN
  IF to_regclass('public.parent_alert_settings') IS NOT NULL THEN
    ALTER TABLE "parent_alert_settings" ADD COLUMN IF NOT EXISTS "home_checks" boolean NOT NULL DEFAULT true;
  END IF;
END $$;
