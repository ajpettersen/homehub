-- "Family events only" on the wall screen. Both tables are new, so applying
-- this changes nothing that exists. Event titles are never stored: event_key
-- is a hash of the calendar link and the event's title.
CREATE TABLE IF NOT EXISTS "kiosk_calendar_filter" (
  "household_id" integer PRIMARY KEY REFERENCES "households"("id") ON DELETE CASCADE,
  "family_only" boolean NOT NULL DEFAULT false,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS "calendar_event_sorts" (
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "event_key" text NOT NULL,
  "kind" text NOT NULL CHECK ("kind" IN ('family', 'work')),
  "sorted_by" text NOT NULL CHECK ("sorted_by" IN ('ai', 'parent')),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("household_id", "event_key")
);
