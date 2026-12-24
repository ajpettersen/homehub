-- Kids' gym workouts from the owner's assistant (owner, 2026-12-24: Harper
-- loads Holden's, Brody's and Daphne's workouts at 6 AM, alongside the
-- parents'). Through /api/gym-kid-workouts (api-server routes/gymKidWorkouts.ts,
-- lib/gymKidWorkoutsApi.ts).
--
-- 1. `on_date`: a gym workout for that one day only. It doesn't come back the
--    next week; once it's past it doesn't count toward the household's 40
--    routines or show in Kids → Routines, and the API deletes it two weeks on.
--    Its `days` still holds that date's weekday.
-- 2. `external_id`: the assistant's own id for a workout. One id covers one
--    workout for several kids: one routine per kid, all with the same id
--    (unique per household and kid), so a PUT by that id can add or drop a kid.
-- 3. `kid_routine_external_days`: which kids finished which assistant workout
--    on which day, kept even if the routine row is dropped and made again, so
--    a kid dropped from a workout and added back the same day can't be paid its
--    stars twice. Pruned after 30 days. No foreign key to family_members: it's
--    a record of a payout, not something a member owns.
--
-- Reads work before this is applied (every routine is weekly then, with no
-- assistant id); only the assistant's routes answer 503 until it is. Additive
-- only. Safe to run twice.
ALTER TABLE "kid_routines" ADD COLUMN IF NOT EXISTS "on_date" date;
ALTER TABLE "kid_routines" ADD COLUMN IF NOT EXISTS "external_id" text;
DO $$ BEGIN
  ALTER TABLE "kid_routines" ADD CONSTRAINT "kid_routines_external_id_length"
    CHECK ("external_id" IS NULL OR char_length("external_id") BETWEEN 1 AND 200);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS "kid_routines_external_id_member"
  ON "kid_routines" ("household_id", "external_id", "member_id") WHERE "external_id" IS NOT NULL;

CREATE TABLE IF NOT EXISTS "kid_routine_external_days" (
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "external_id" text NOT NULL,
  "member_id" integer NOT NULL,
  "day" date NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("household_id", "external_id", "member_id", "day")
);
