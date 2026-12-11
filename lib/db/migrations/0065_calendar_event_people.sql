-- Who each wall screen calendar event is for (lib/calendarPeople.ts). A new
-- table, so applying this changes nothing that exists. No titles,
-- descriptions or attendees are stored: event_key is a hash.
CREATE TABLE IF NOT EXISTS "calendar_event_people" (
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "event_key" text NOT NULL,
  "member_ids" integer[] NOT NULL DEFAULT '{}',
  "assigned_by" text NOT NULL CHECK ("assigned_by" IN ('ai', 'parent')),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("household_id", "event_key")
);
