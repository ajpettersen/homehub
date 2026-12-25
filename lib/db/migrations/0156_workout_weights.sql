-- Weights on the parents' shared gym card (AJ, 2026-12-24: "add in the weight
-- we are choosing for the exercise"). AJ and Emily share one workout but lift
-- their own weights, so a weight belongs to a person and an exercise's words,
-- never to the shared workout (whose planned weight_lbs stays as it is: an
-- entry never changes it).
--
-- workout_weights: one row per person, exercise words and day (the server
-- replaces a day's row under a lock per person; no unique index, so a member
-- merge can move every row). `exercise_key` is the words as they normalize
-- ("Goblet squat" → "goblet squat"), `exercise` the words as shown; the
-- workout and its exercise row are kept for the app's view and fall away to
-- null when either is deleted. Weights are in half pounds (0–1999: 0 to
-- 999.5 lb). The server keeps each person's latest 30 per exercise words.
--
-- Reads work before this is applied (no weights shown); saving one answers
-- 503 until it is. Additive only. Safe to run twice.
CREATE TABLE IF NOT EXISTS "workout_weights" (
  "id" serial PRIMARY KEY,
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "member_id" integer NOT NULL REFERENCES "family_members"("id") ON DELETE CASCADE,
  "exercise_key" text NOT NULL
    CONSTRAINT "workout_weights_key_length" CHECK (char_length("exercise_key") BETWEEN 1 AND 80),
  "exercise" text NOT NULL
    CONSTRAINT "workout_weights_exercise_length" CHECK (char_length("exercise") BETWEEN 1 AND 120),
  "half_lbs" integer NOT NULL
    CONSTRAINT "workout_weights_range" CHECK ("half_lbs" BETWEEN 0 AND 1999),
  "day" date NOT NULL,
  "workout_id" integer REFERENCES "workouts"("id") ON DELETE SET NULL,
  "workout_exercise_id" integer REFERENCES "workout_exercises"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "workout_weights_person_idx"
  ON "workout_weights" ("household_id", "member_id", "exercise_key", "day" DESC);
CREATE INDEX IF NOT EXISTS "workout_weights_workout_idx" ON "workout_weights" ("workout_id");

-- Who was taking part in the workout when each weight was logged (the person themselves included), so sharing is
-- judged by then, not by who is on the workout now: a parent who adds themselves to the other's workout later
-- doesn't see, change or clear the weights logged before. A weight logged alone is its owner's only. Kept right
-- through a member merge (memberMerge REFS, sameAs weight_id).
CREATE TABLE IF NOT EXISTS "workout_weight_sharers" (
  "weight_id" integer NOT NULL REFERENCES "workout_weights"("id") ON DELETE CASCADE,
  "member_id" integer NOT NULL REFERENCES "family_members"("id") ON DELETE CASCADE,
  PRIMARY KEY ("weight_id", "member_id")
);
CREATE INDEX IF NOT EXISTS "workout_weight_sharers_member_idx" ON "workout_weight_sharers" ("member_id");
