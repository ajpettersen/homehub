-- A kid tapped Start on a morning routine on a day off (the owner,
-- 2026-12-23: "No morning routine notification on non school days, maybe
-- ability to turn it on once awake?"). On a school day a morning routine opens
-- at its set start, or at the first kid's Hatch wake-up if that's earlier; on
-- a day off it opens only when the first kid's Hatch wake-up goes off, or when
-- a kid taps Start on the wall screen (Kids → Routines), for every kid in that
-- routine (api-server lib/routineWindowRules.ts).
--
-- One row per routine and household-local day: the screen's local time it was
-- started ("HH:MM", the same clock as the routine's own window) and when.
-- Starting again the same day changes nothing. Deleting the routine deletes
-- its rows. Nothing else is stored.
--
-- New table, additive only. Safe to run twice.
CREATE TABLE IF NOT EXISTS "kid_routine_starts" (
  "routine_id" integer NOT NULL REFERENCES "kid_routines"("id") ON DELETE CASCADE,
  "day" date NOT NULL,
  "started_at" text NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("routine_id", "day"),
  CONSTRAINT "kid_routine_starts_time_format" CHECK ("started_at" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
);
