-- The couple's wedding anniversary (People → Your family): one row per
-- household with the date and the two parents it belongs to. A new table
-- only, additive; running it twice is harmless.
--
-- Kept once per household rather than on each person, so the two parents can
-- never disagree about the date. A parent deleted later leaves the date (their
-- id goes null); the wall screen then says "Anniversary" with the names left.
CREATE TABLE IF NOT EXISTS "household_anniversaries" (
  "household_id" integer PRIMARY KEY REFERENCES "households"("id") ON DELETE CASCADE,
  "on_date" date NOT NULL,
  "partner_a_id" integer REFERENCES "family_members"("id") ON DELETE SET NULL,
  "partner_b_id" integer REFERENCES "family_members"("id") ON DELETE SET NULL,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
