CREATE TABLE IF NOT EXISTS "kiosk_reminders" (
  "id" serial PRIMARY KEY,
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "title" text NOT NULL,
  "family_member_id" integer REFERENCES "family_members"("id") ON DELETE SET NULL,
  "time" text NOT NULL,
  "days" integer NOT NULL DEFAULT 0,
  "on_date" date,
  "enabled" boolean NOT NULL DEFAULT true,
  "last_done_on" date,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "kiosk_reminders_time_format" CHECK ("time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  CONSTRAINT "kiosk_reminders_days_range" CHECK ("days" BETWEEN 0 AND 127),
  CONSTRAINT "kiosk_reminders_repeat_or_once" CHECK (("days" > 0 AND "on_date" IS NULL) OR ("days" = 0 AND "on_date" IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS "kiosk_reminders_household_idx" ON "kiosk_reminders" ("household_id");
