-- How the wall screen knew who a voice grocery ask or reminder is from/for
-- (the owner's ask, 2026-12-17: "guess by voice, and if they really don't
-- know then ask"): 'said' (the name was said), 'voice' (guessed from a taught
-- voice saying the wake name), 'answer' (answered "Who's asking?" or "Who's
-- the reminder for?"). Kitchen shows a guessed asker as "Holden (by voice)",
-- and Calendar → Reminders likewise, so a parent can tell a guess from a name.
-- A label only: nothing reads it to decide anything.
-- Its own table, so every existing read of grocery_requests and
-- kiosk_reminders works before and after; rows go with the ask or reminder.
-- New table, additive only. Safe to run twice.
CREATE TABLE IF NOT EXISTS "voice_asker_marks" (
  "id" serial PRIMARY KEY,
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "grocery_request_id" integer REFERENCES "grocery_requests"("id") ON DELETE CASCADE,
  "reminder_id" integer REFERENCES "kiosk_reminders"("id") ON DELETE CASCADE,
  "source" text NOT NULL CONSTRAINT "voice_asker_marks_source_check" CHECK ("source" IN ('said', 'voice', 'answer')),
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "voice_asker_marks_one_target" CHECK (("grocery_request_id" IS NULL) <> ("reminder_id" IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS "voice_asker_marks_grocery_idx" ON "voice_asker_marks" ("grocery_request_id");
CREATE UNIQUE INDEX IF NOT EXISTS "voice_asker_marks_reminder_idx" ON "voice_asker_marks" ("reminder_id");
CREATE INDEX IF NOT EXISTS "voice_asker_marks_household_idx" ON "voice_asker_marks" ("household_id");
