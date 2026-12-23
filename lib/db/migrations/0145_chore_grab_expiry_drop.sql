-- "Up for grabs" bonus chores, the owner's rules of 2026-12-23
-- (api-server lib/choreGrabs.ts):
-- - A kid's grabbed copy not done (or waiting for a parent's approval) 24
--   hours after it was grabbed goes away and its spot returns to the posting.
-- - A kid can drop one at the wall screen: free within 2 minutes of grabbing
--   (an accidental tap), else half the chore's stars, rounded down. Letting
--   it run out costs the same half.
-- - Either cost is one 'grab_cost' row in the stars ledger, exactly once per
--   copy (its occurrence key is "grab:<copy id>"; its chore_id is the
--   posting, for the once-per-posting-a-day limit), never edited. A parent
--   can give it back once: an ordinary 'chore_undo' row that copies the key,
--   and only such a give-back may be a positive 'chore_undo'.
--
-- The 24 hours live in their own table, one row per grabbed copy, so the
-- chores table (read everywhere) is unchanged: before this is applied,
-- grabbing works as it did and nothing runs out. Copies grabbed before it
-- have no row and never run out (the rule didn't exist when they were
-- taken). A parent taking back a copy's stars or rejecting its paid work
-- (which reopens it) gives it a fresh 24 hours.
--
-- Additive only, safe to run twice. The ledger's type and sign checks are
-- rebuilt with every type they had (0093's list) plus 'grab_cost'.
CREATE TABLE IF NOT EXISTS "chore_grab_deadlines" (
  "chore_id" integer PRIMARY KEY REFERENCES "chores"("id") ON DELETE CASCADE,
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "ends_at" timestamp with time zone NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "chore_grab_deadlines_ends_idx" ON "chore_grab_deadlines" ("ends_at");
CREATE INDEX IF NOT EXISTS "chore_grab_deadlines_household_idx" ON "chore_grab_deadlines" ("household_id", "ends_at");

ALTER TABLE "point_transactions" DROP CONSTRAINT IF EXISTS "point_transactions_type_check";
ALTER TABLE "point_transactions" ADD CONSTRAINT "point_transactions_type_check"
  CHECK ("type" IN ('chore', 'chore_undo', 'reward', 'adjustment', 'wallet', 'routine', 'grab_cost'));
ALTER TABLE "point_transactions" DROP CONSTRAINT IF EXISTS "point_transactions_sign_check";
ALTER TABLE "point_transactions" ADD CONSTRAINT "point_transactions_sign_check" CHECK (
  ("type" IN ('chore', 'routine') AND "points" > 0)
  OR ("type" IN ('reward', 'wallet', 'grab_cost') AND "points" < 0)
  -- Taking back chore stars is negative; only giving back a grab cost (its key starts "grab:") is positive.
  -- COALESCE: a missing key must fail the check, not pass it as unknown.
  OR ("type" = 'chore_undo' AND ("points" < 0 OR ("points" > 0 AND COALESCE("occurrence_key", '') LIKE 'grab:%')))
  OR ("type" = 'adjustment' AND "points" <> 0)
);
-- One cost per grabbed copy, whether dropped or run out. Keyed by the copy's
-- id in the text (chore_id is cleared when the copy is deleted).
CREATE UNIQUE INDEX IF NOT EXISTS "point_transactions_grab_cost_unique"
  ON "point_transactions" ("occurrence_key")
  WHERE "type" = 'grab_cost';
