-- A kid staying home from school today (the owner, 2026-12-22: "if a kid is
-- staying home from school what does the routine do?"). "School day" is
-- household-wide, and "No school today" (Calendar → Leaving) cancels school
-- for every kid. A parent now taps "Home today" for one kid in the app (Kids,
-- or Calendar → Leaving); for that kid, that day, the wall screen drops their
-- school morning, their bus countdown and Home's nag about their chores, and
-- the other kids are unchanged (api-server lib/kidHomeToday.ts).
--
-- One row per household, kid and household-local date. Only the row for
-- today counts, so it ends at the household's midnight with no job; rows a
-- couple of days old are deleted on the next change. Deleting the kid deletes
-- their rows (the member foreign key with household_id, like
-- hatch_light_owners). Merging duplicate members moves them (lib/memberMerge.ts
-- REFS). Nothing but the kid, the day and when it was set is stored.
--
-- New table, additive only. Safe to run twice.
CREATE TABLE IF NOT EXISTS "kid_home_today" (
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "family_member_id" integer NOT NULL,
  "on_date" date NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("household_id", "family_member_id", "on_date"),
  CONSTRAINT "kid_home_today_member_fk" FOREIGN KEY ("family_member_id", "household_id")
    REFERENCES "family_members"("id", "household_id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "kid_home_today_member_idx" ON "kid_home_today" ("family_member_id");
