-- Sitter mode check-in: tonight's notes for the babysitter (bedtimes per
-- kid, screen time, food, where the parents are and when they're home,
-- extra notes), asked for when a parent turns sitter mode on
-- (lib/babysitterTonight.ts, routes/babysitter.ts). One row per household.
-- `tonight` is shown on the wall screen's Sitter tab only while sitter mode
-- is on, and is set back to null when it goes off (by hand or when "until"
-- passes). `defaults` keeps the last values used, only to prefill the next
-- check-in; it is never shown on the wall screen. Both are JSON written by
-- the server's own parser (texts at most 300 characters, chips from a fixed
-- list). A separate table so babysitter_info works before this runs. New
-- table, additive only. Safe to run twice.
CREATE TABLE IF NOT EXISTS "babysitter_tonight" (
  "household_id" integer PRIMARY KEY REFERENCES "households"("id") ON DELETE CASCADE,
  "tonight" jsonb,
  "defaults" jsonb,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
