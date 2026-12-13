-- The kids' school calendars (Settings → Calendar & weather → School
-- calendar): iCal links, stored encrypted, that decide which days have no
-- school, a late start or an early release. Additive: a new table only.
CREATE TABLE IF NOT EXISTS "school_calendars" (
  "household_id" integer PRIMARY KEY REFERENCES "households"("id") ON DELETE CASCADE,
  "calendars_encrypted" text,
  "copies" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "departure_rules" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
