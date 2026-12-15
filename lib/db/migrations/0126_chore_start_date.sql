-- A chore can start later (Kids → Chores → "Starts"; owner, 2026-12-15). Until
-- its start date it isn't on the wall screen, isn't read out by voice, and
-- can't be checked off (the server refuses). A repeating chore's first
-- occurrence is its start date. Only a parent sets it (lib/choreEditRules.ts).
-- Existing chores keep NULL: they've already started, nothing changes.
-- Additive only, safe to run twice. Apply before deploying the code that
-- selects it (every chore read names the column).
ALTER TABLE "chores" ADD COLUMN IF NOT EXISTS "start_date" date;
