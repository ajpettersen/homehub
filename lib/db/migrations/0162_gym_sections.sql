-- The gym screen's workout in sections, the kids' once-at-the-end game and
-- their progress log (owner, 2026-12-29).
--
-- 1. workout_exercises.section: warmup, weights, finisher or stretch, as the
--    assistant sent it; null = worked out from the notes, name and muscle
--    groups (api-server lib/gymSections.ts). per_side: "each side"; null =
--    worked out from the name and notes.
-- 2. workout_section_checks: one row per section checked off on the gym screen
--    (one check covers both parents), kept when it's unchecked again, so a
--    late resend can be told from a new tap. The last section has no row: its
--    check is the workout's own completed state. A workout moved to another
--    day starts with none checked.
--    workouts.session_status_changed_at: when a workout was last completed,
--    reopened, skipped… by anyone (a trigger, so the app's and the assistant's
--    changes count). A check from the gym screen older than that changes
--    nothing. session_status_tap / tap: which screen's tap made the change.
-- 3. kiosk_gym_settings.unlocked_until: until when a gym screen's workouts are
--    unlocked, so a server restart doesn't lock them mid-workout. A trigger
--    clears it in the same update that sets or removes the PIN.
-- 4. kid_routine_steps.once_at_end: a gym exercise done once, after the last
--    set, instead of in every set; the workout's stars are paid when it's done.
-- 5. gym_kid_workout_log: one row per kid's gym workout per day started, for
--    GET /api/gym-kid-workouts/progress. Kept apart from kid_routines, whose
--    one-day workouts are deleted two weeks on. Filled from what's there.
--
-- Before this is applied the app works as before (no section checks, no end
-- game); writes that need it answer 503. Additive only. Safe to run twice.
ALTER TABLE "workout_exercises" ADD COLUMN IF NOT EXISTS "section" text;
ALTER TABLE "workout_exercises" ADD COLUMN IF NOT EXISTS "per_side" boolean;
DO $$ BEGIN
  ALTER TABLE "workout_exercises" ADD CONSTRAINT "workout_exercises_section_check"
    CHECK ("section" IS NULL OR "section" IN ('warmup', 'weights', 'finisher', 'stretch'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "workout_section_checks" (
  "workout_id" integer NOT NULL REFERENCES "workouts"("id") ON DELETE CASCADE,
  "section" text NOT NULL
    CONSTRAINT "workout_section_checks_section_check" CHECK ("section" IN ('warmup', 'weights', 'finisher', 'stretch')),
  -- Null: unchecked again.
  "checked_at" timestamp with time zone,
  "changed_at" timestamp with time zone NOT NULL DEFAULT now(),
  "tap" text,
  PRIMARY KEY ("workout_id", "section")
);

ALTER TABLE "workouts" ADD COLUMN IF NOT EXISTS "session_status_changed_at" timestamp with time zone;
ALTER TABLE "workouts" ADD COLUMN IF NOT EXISTS "session_status_tap" text;
CREATE OR REPLACE FUNCTION "homehub_workout_state_changed"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."session_status" IS DISTINCT FROM OLD."session_status" THEN
    NEW."session_status_changed_at" := now();
    NEW."session_status_tap" := NULL;
  END IF;
  IF NEW."scheduled_date" IS DISTINCT FROM OLD."scheduled_date" THEN
    UPDATE "workout_section_checks" SET "checked_at" = NULL, "changed_at" = now(), "tap" = NULL WHERE "workout_id" = NEW."id";
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS "workouts_state_changed" ON "workouts";
CREATE TRIGGER "workouts_state_changed" BEFORE UPDATE OF "session_status", "scheduled_date" ON "workouts"
  FOR EACH ROW EXECUTE FUNCTION "homehub_workout_state_changed"();

ALTER TABLE "kiosk_gym_settings" ADD COLUMN IF NOT EXISTS "unlocked_until" timestamp with time zone;
CREATE OR REPLACE FUNCTION "homehub_gym_pin_changed"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."pin_hash" IS DISTINCT FROM OLD."pin_hash" THEN NEW."unlocked_until" := NULL; END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS "kiosk_gym_settings_pin_changed" ON "kiosk_gym_settings";
CREATE TRIGGER "kiosk_gym_settings_pin_changed" BEFORE UPDATE OF "pin_hash" ON "kiosk_gym_settings"
  FOR EACH ROW EXECUTE FUNCTION "homehub_gym_pin_changed"();

ALTER TABLE "kid_routine_steps" ADD COLUMN IF NOT EXISTS "once_at_end" boolean NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS "gym_kid_workout_log" (
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "member_id" integer NOT NULL REFERENCES "family_members"("id") ON DELETE CASCADE,
  -- Not a foreign key: the log outlives the workout.
  "routine_id" integer NOT NULL,
  "day" date NOT NULL,
  "title" text NOT NULL,
  "external_id" text,
  "sets" integer NOT NULL,
  "sets_done" integer NOT NULL,
  -- Null when it isn't known (days from before this log).
  "started_at" timestamp with time zone,
  "finished_at" timestamp with time zone,
  "stars" integer NOT NULL DEFAULT 0,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("routine_id", "day")
);
CREATE INDEX IF NOT EXISTS "gym_kid_workout_log_household_day_idx" ON "gym_kid_workout_log" ("household_id", "day");
INSERT INTO "gym_kid_workout_log" ("household_id", "member_id", "routine_id", "day", "title", "external_id", "sets", "sets_done", "started_at", "finished_at", "stars")
SELECT r."household_id", r."member_id", r."id", x."day", r."name", r."external_id", r."sets",
  CASE WHEN d."day" IS NOT NULL THEN r."sets" ELSE LEAST(s."done", r."sets") END,
  NULL, d."finished_at",
  COALESCE((SELECT sum(p."points") FROM "point_transactions" p
    WHERE p."routine_id" = r."id" AND p."type" = 'routine' AND p."occurrence_key" = x."day"::text), 0)
FROM "kid_routines" r
JOIN (
  SELECT "routine_id", "day" FROM "kid_routine_sets" WHERE "done" > 0
  UNION SELECT "routine_id", "day" FROM "kid_routine_days"
) x ON x."routine_id" = r."id"
LEFT JOIN "kid_routine_sets" s ON s."routine_id" = r."id" AND s."day" = x."day"
LEFT JOIN "kid_routine_days" d ON d."routine_id" = r."id" AND d."day" = x."day"
WHERE r."shows_on" = 'gym'
ON CONFLICT ("routine_id", "day") DO NOTHING;
