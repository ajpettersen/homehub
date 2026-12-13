-- Kids' routines (morning, after school, bedtime): a parent sets them up per
-- kid in the app; the wall screen shows one step at a time while a routine's
-- window is open. Progress is per household-local day. Finishing a routine
-- can earn points through the existing ledger (a new 'routine' row type, at
-- most once per routine per day). Additive only: two CHECK constraints on
-- point_transactions are widened. Safe to run twice.

CREATE TABLE IF NOT EXISTS "kid_routines" (
  "id" serial PRIMARY KEY,
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "member_id" integer NOT NULL,
  "name" text NOT NULL,
  -- Weekdays it runs: a bit mask, Sunday = 1 (the same as kiosk_reminders.days).
  "days" integer NOT NULL,
  -- The window, wall-clock "HH:MM" in the household's time (the screen's).
  "starts_at" text NOT NULL,
  "ends_at" text NOT NULL,
  -- Points for finishing it on a day; 0 = none.
  "points" integer NOT NULL DEFAULT 0,
  "created_by" text NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "kid_routines_member_household_fk" FOREIGN KEY ("member_id", "household_id")
    REFERENCES "family_members"("id", "household_id") ON DELETE CASCADE,
  CONSTRAINT "kid_routines_name_length" CHECK (char_length("name") BETWEEN 1 AND 40),
  CONSTRAINT "kid_routines_days_range" CHECK ("days" BETWEEN 1 AND 127),
  CONSTRAINT "kid_routines_starts_format" CHECK ("starts_at" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  CONSTRAINT "kid_routines_ends_format" CHECK ("ends_at" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  CONSTRAINT "kid_routines_window_order" CHECK ("starts_at" < "ends_at"),
  CONSTRAINT "kid_routines_points_range" CHECK ("points" BETWEEN 0 AND 1000)
);
CREATE INDEX IF NOT EXISTS "kid_routines_household_idx" ON "kid_routines" ("household_id");

-- Its steps, in order: short text and an icon from a fixed set (no photos).
CREATE TABLE IF NOT EXISTS "kid_routine_steps" (
  "id" serial PRIMARY KEY,
  "routine_id" integer NOT NULL REFERENCES "kid_routines"("id") ON DELETE CASCADE,
  "position" integer NOT NULL,
  "text" text NOT NULL,
  "icon" text NOT NULL,
  CONSTRAINT "kid_routine_steps_text_length" CHECK (char_length("text") BETWEEN 1 AND 60),
  CONSTRAINT "kid_routine_steps_icon_length" CHECK (char_length("icon") BETWEEN 1 AND 30)
);
CREATE INDEX IF NOT EXISTS "kid_routine_steps_routine_idx" ON "kid_routine_steps" ("routine_id", "position");

-- Steps done on a local day. Deleting the row is "not done".
CREATE TABLE IF NOT EXISTS "kid_routine_step_marks" (
  "routine_id" integer NOT NULL REFERENCES "kid_routines"("id") ON DELETE CASCADE,
  "day" date NOT NULL,
  "step_id" integer NOT NULL REFERENCES "kid_routine_steps"("id") ON DELETE CASCADE,
  "done_at" timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("routine_id", "day", "step_id")
);

-- A routine finished on a local day: streaks count these.
CREATE TABLE IF NOT EXISTS "kid_routine_days" (
  "routine_id" integer NOT NULL REFERENCES "kid_routines"("id") ON DELETE CASCADE,
  "day" date NOT NULL,
  "finished_at" timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("routine_id", "day")
);

-- Points for a finished routine: type 'routine', linked to the routine, and
-- the day in occurrence_key, at most once per routine per day.
ALTER TABLE "point_transactions" ADD COLUMN IF NOT EXISTS "routine_id" integer
  REFERENCES "kid_routines"("id") ON DELETE SET NULL;
ALTER TABLE "point_transactions" DROP CONSTRAINT IF EXISTS "point_transactions_type_check";
ALTER TABLE "point_transactions" ADD CONSTRAINT "point_transactions_type_check"
  CHECK ("type" IN ('chore', 'chore_undo', 'reward', 'adjustment', 'wallet', 'routine'));
ALTER TABLE "point_transactions" DROP CONSTRAINT IF EXISTS "point_transactions_sign_check";
ALTER TABLE "point_transactions" ADD CONSTRAINT "point_transactions_sign_check" CHECK (
  ("type" IN ('chore', 'routine') AND "points" > 0)
  OR ("type" IN ('chore_undo', 'reward', 'wallet') AND "points" < 0)
  OR ("type" = 'adjustment' AND "points" <> 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS "point_transactions_routine_day_unique"
  ON "point_transactions" ("routine_id", "occurrence_key")
  WHERE "type" = 'routine' AND "routine_id" IS NOT NULL;
