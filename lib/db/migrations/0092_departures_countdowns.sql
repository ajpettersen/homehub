-- "Leave in 12 minutes" and countdowns on the wall screen. Additive.
--
-- Departures: a parent's school-run times ("School bus" at 07:10 on
-- weekdays). `days` is the same bit mask as kiosk_reminders (Sunday = 1 …
-- Saturday = 64). `exceptions` is a short list of dates with another time
-- or none: [{"date": "2027-01-06", "time": "09:10"}, {"date": "...", "time": null}].
-- `window_minutes` before it, the wall screen flips to a full-screen
-- countdown; `announce` chimes and says it then and at 5 minutes.
-- `member_ids`: the family members it's for (shown in their colours).
CREATE TABLE IF NOT EXISTS "kiosk_departures" (
  "id" serial PRIMARY KEY,
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "name" text NOT NULL,
  "time" text NOT NULL,
  "days" integer NOT NULL DEFAULT 0,
  "exceptions" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "window_minutes" integer NOT NULL DEFAULT 10,
  "announce" boolean NOT NULL DEFAULT true,
  "member_ids" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "enabled" boolean NOT NULL DEFAULT true,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "kiosk_departures_household_idx" ON "kiosk_departures" ("household_id");

-- Countdowns a parent adds ("Disney", 2027-02-14). Hidden once the date has passed.
CREATE TABLE IF NOT EXISTS "kiosk_countdowns" (
  "id" serial PRIMARY KEY,
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "name" text NOT NULL,
  "on_date" date NOT NULL,
  "emoji" text,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "kiosk_countdowns_household_idx" ON "kiosk_countdowns" ("household_id");

-- A parent's settings for one calendar event series (keyed like
-- calendar_event_people's parent rows: a hash of calendar link + series):
-- travel minutes for "Leave by 3:40 for Hockey", and "count down to this".
CREATE TABLE IF NOT EXISTS "calendar_series_settings" (
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "series_key" text NOT NULL,
  "travel_minutes" integer,
  "count_down" boolean NOT NULL DEFAULT false,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("household_id", "series_key")
);
