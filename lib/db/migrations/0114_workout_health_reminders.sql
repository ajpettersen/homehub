-- Workouts: Health counts and the opt-in "mark your workout" reminder.
-- New tables only, additive. Safe to run twice.
--
-- workout_moves: one row each time a planned workout is moved to another day
-- (the app's reschedule, or "Pushed" from the reminder). Health counts these
-- as "moved". Only dates are kept, never what the workout was.
CREATE TABLE IF NOT EXISTS "workout_moves" (
  "id" serial PRIMARY KEY,
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "workout_id" integer NOT NULL REFERENCES "workouts"("id") ON DELETE CASCADE,
  "from_date" date NOT NULL,
  "to_date" date NOT NULL,
  "moved_at" timestamp with time zone NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "workout_moves_workout_idx" ON "workout_moves" ("workout_id");
CREATE INDEX IF NOT EXISTS "workout_moves_household_from_idx" ON "workout_moves" ("household_id", "from_date");

-- workout_reminder_settings: each adult's own reminder, off until they turn
-- it on. One push per planned workout of theirs that isn't marked by remind_at
-- (household local time) on its day. No row means off.
CREATE TABLE IF NOT EXISTS "workout_reminder_settings" (
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "member_id" integer NOT NULL REFERENCES "family_members"("id") ON DELETE CASCADE,
  "enabled" boolean NOT NULL DEFAULT false,
  "remind_at" text NOT NULL DEFAULT '19:00'
    CONSTRAINT "workout_reminder_settings_time_check" CHECK ("remind_at" ~ '^(?:0[5-9]|1[0-9]|2[0-2]):[0-5][0-9]$'),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("household_id", "member_id")
);
