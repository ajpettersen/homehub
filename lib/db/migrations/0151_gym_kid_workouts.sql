-- Kids' workouts on the gym screen (AJ, 2026-12-24: "Can we add kids workouts
-- with stars to the little homie?"). A kid's gym workout is one of their
-- routines (Kids → Routines) shown on the gym screen instead of the kitchen's
-- wall screen. The kitchen never shows it (api-server lib/kidRoutines.ts).
--
-- 1. Where a routine shows: 'kitchen' (the default, so every routine made
--    before this stays where it was) or 'gym'.
-- 2. How many sets a gym workout is done in (1–5, default 3): its steps are
--    the exercises, listed once, and the kid taps Set 1, Set 2, Set 3 on the
--    gym screen. Kitchen routines ignore it.
-- 3. Each day's done sets: one row per routine and household-local day,
--    holding how many sets are done (sets are done in order, so a count says
--    which). Finishing the last set records kid_routine_days and pays the
--    routine's stars once that day, exactly as a kitchen routine does (the
--    ledger's routine + day index). Deleting the routine deletes its rows.
--
-- Reads work before this is applied (every routine is the kitchen's then);
-- saving a gym routine answers 503 until it is. Additive only. Safe to run
-- twice.
ALTER TABLE "kid_routines" ADD COLUMN IF NOT EXISTS "shows_on" text NOT NULL DEFAULT 'kitchen';
DO $$ BEGIN
  ALTER TABLE "kid_routines" ADD CONSTRAINT "kid_routines_shows_on_check"
    CHECK ("shows_on" IN ('kitchen', 'gym'));
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE "kid_routines" ADD COLUMN IF NOT EXISTS "sets" integer NOT NULL DEFAULT 3;
DO $$ BEGIN
  ALTER TABLE "kid_routines" ADD CONSTRAINT "kid_routines_sets_range"
    CHECK ("sets" BETWEEN 1 AND 5);
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "kid_routine_sets" (
  "routine_id" integer NOT NULL REFERENCES "kid_routines"("id") ON DELETE CASCADE,
  "day" date NOT NULL,
  "done" integer NOT NULL
    CONSTRAINT "kid_routine_sets_done_range" CHECK ("done" BETWEEN 0 AND 5),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("routine_id", "day")
);
