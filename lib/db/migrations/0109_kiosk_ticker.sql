-- The wall screen's news ticker (Settings → Wall screen → Ticker): which kinds
-- of items it shows, the sports teams it follows, and garbage/recycling night.
-- Countdowns reuse kiosk_countdowns (0092); birthdays come from
-- family_members.birth_date. Nothing here is secret.
-- New table, additive only. Safe to run twice.
CREATE TABLE IF NOT EXISTS "kiosk_ticker_settings" (
  "household_id" integer PRIMARY KEY REFERENCES "households"("id") ON DELETE CASCADE,
  "enabled" boolean NOT NULL DEFAULT true,
  -- {"sports": true, "school": false, …}; a missing kind is on.
  "kinds" jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- [{"league": "nfl", "id": "16", "name": "Minnesota Vikings"}, …] (at most 12).
  "teams" jsonb,
  -- 0 = Sunday … 6 = Saturday; null = no garbage night shown.
  "trash_weekday" integer
    CONSTRAINT "kiosk_ticker_settings_trash_weekday_check" CHECK ("trash_weekday" BETWEEN 0 AND 6),
  -- 'none', 'weekly' or 'biweekly' (every other week, counted from recycling_start).
  "recycling" text NOT NULL DEFAULT 'none'
    CONSTRAINT "kiosk_ticker_settings_recycling_check" CHECK ("recycling" IN ('none', 'weekly', 'biweekly')),
  "recycling_start" date,
  -- The first day this season the forecast had snow (set by the server, for "first snow").
  "first_snow_on" date,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
