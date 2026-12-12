-- Bonus chores a parent posts as "up for grabs": the wall screen lists them,
-- a kid taps one and picks their name, and that kid gets their own copy of it
-- (grabbed_from_id points back at the posting). The posting itself is never
-- checked off. grab_limit is how many kids may take it (1 unless a parent
-- allows more). Additive only; safe to run twice.
ALTER TABLE "chores" ADD COLUMN IF NOT EXISTS "up_for_grabs" boolean NOT NULL DEFAULT false;
ALTER TABLE "chores" ADD COLUMN IF NOT EXISTS "grab_limit" integer;
ALTER TABLE "chores" ADD COLUMN IF NOT EXISTS "grabbed_from_id" integer;

ALTER TABLE "chores" DROP CONSTRAINT IF EXISTS "chores_grabbed_from_fk";
ALTER TABLE "chores" ADD CONSTRAINT "chores_grabbed_from_fk"
  FOREIGN KEY ("grabbed_from_id") REFERENCES "chores"("id") ON DELETE SET NULL;

ALTER TABLE "chores" DROP CONSTRAINT IF EXISTS "chores_grab_limit_check";
ALTER TABLE "chores" ADD CONSTRAINT "chores_grab_limit_check"
  CHECK ("grab_limit" IS NULL OR "grab_limit" BETWEEN 1 AND 10);

-- A posting has no one assigned; a grabbed copy is never itself a posting.
ALTER TABLE "chores" DROP CONSTRAINT IF EXISTS "chores_up_for_grabs_check";
ALTER TABLE "chores" ADD CONSTRAINT "chores_up_for_grabs_check"
  CHECK (NOT "up_for_grabs" OR ("assignee_id" IS NULL AND "grabbed_from_id" IS NULL));

-- One copy per kid per posting.
CREATE UNIQUE INDEX IF NOT EXISTS "chores_grabbed_once"
  ON "chores" ("grabbed_from_id", "assignee_id") WHERE "grabbed_from_id" IS NOT NULL;
