-- Personal bests for the kids' gym exercises (AJ, 2026-12-24: "Build personal
-- bests"). A parent marks an exercise of a kid's gym workout (Kids → Routines,
-- "Shows on: Gym screen") as keeping score: the highest number ("Make 10 free
-- throws": how many went in), the fastest time, or the longest
-- time ("plank as long as you can"). At the gym screen the kid
-- taps the exercise's chip, types a number and sees the best to beat. Scores
-- pay no stars, ever.
--
-- 1. kid_routine_steps.keeps_score: null (the default: no score), 'highest' or
--    'fastest' or 'longest'. Only gym workouts' steps carry one.
-- 2. kid_exercise_scores: one row per score saved, kept by household, kid and
--    the exercise's words as they normalize ("Make 10 free throws" →
--    "make 10 free throws") plus the kind, never by step row, so editing a
--    workout (which rewrites its steps) or next week's copy keeps the bests.
--    `exercise` keeps the words as typed, for the app's list. A highest score
--    is 0–9999; a time is seconds, 1–3599 (59:59). The server keeps a
--    kid's best plus the latest 20 per exercise and deletes older ones.
--    Deleting the kid deletes their scores; a member merge moves them.
--
-- Reads work before this is applied (nothing keeps score then); saving a
-- workout with a score, or a score, answers 503 until it is. Additive only.
-- Safe to run twice.
ALTER TABLE "kid_routine_steps" ADD COLUMN IF NOT EXISTS "keeps_score" text;
DO $$ BEGIN
  ALTER TABLE "kid_routine_steps" ADD CONSTRAINT "kid_routine_steps_keeps_score_check"
    CHECK ("keeps_score" IS NULL OR "keeps_score" IN ('highest', 'fastest', 'longest'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "kid_exercise_scores" (
  "id" serial PRIMARY KEY,
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "member_id" integer NOT NULL REFERENCES "family_members"("id") ON DELETE CASCADE,
  "exercise_key" text NOT NULL
    CONSTRAINT "kid_exercise_scores_key_length" CHECK (char_length("exercise_key") BETWEEN 1 AND 80),
  "kind" text NOT NULL
    CONSTRAINT "kid_exercise_scores_kind_check" CHECK ("kind" IN ('highest', 'fastest', 'longest')),
  "value" integer NOT NULL,
  "exercise" text NOT NULL
    CONSTRAINT "kid_exercise_scores_exercise_length" CHECK (char_length("exercise") BETWEEN 1 AND 60),
  "day" date NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "kid_exercise_scores_value_range" CHECK (
    ("kind" = 'highest' AND "value" BETWEEN 0 AND 9999) OR ("kind" IN ('fastest', 'longest') AND "value" BETWEEN 1 AND 3599)
  )
);
CREATE INDEX IF NOT EXISTS "kid_exercise_scores_kid_idx"
  ON "kid_exercise_scores" ("household_id", "member_id", "exercise_key", "kind", "created_at" DESC);

-- 3. kid_exercise_score_settings: what a parent last chose for a kid's exercise
--    words (kind, or null for Off), so a save that leaves Keep score out (Harper
--    replaces the kids' workouts daily, by date) keeps the parent's choice,
--    Off included, even after the workout was deleted and made again.
CREATE TABLE IF NOT EXISTS "kid_exercise_score_settings" (
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "member_id" integer NOT NULL REFERENCES "family_members"("id") ON DELETE CASCADE,
  "exercise_key" text NOT NULL
    CONSTRAINT "kid_exercise_score_settings_key_length" CHECK (char_length("exercise_key") BETWEEN 1 AND 80),
  "kind" text
    CONSTRAINT "kid_exercise_score_settings_kind_check" CHECK ("kind" IS NULL OR "kind" IN ('highest', 'fastest', 'longest')),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("household_id", "member_id", "exercise_key")
);
