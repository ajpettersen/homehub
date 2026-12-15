-- Pictures for chores and rewards on the wall screen (2026-12-15, the family
-- survey: a kindergartner can't read chores or rewards). Each one gets a
-- picture guessed from its title (api-server lib/kidPictures.ts); a parent can
-- pick another (Kids → Routines → Chore & reward pictures), stored here by
-- title so a recurring chore's next copy keeps it. Until this runs the guesses
-- still show and picking says it isn't switched on. New table, additive only.
-- Safe to run twice.
CREATE TABLE IF NOT EXISTS "kid_picture_choices" (
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "kind" text NOT NULL CHECK ("kind" IN ('chore', 'reward')),
  "title_key" text NOT NULL CHECK (char_length("title_key") BETWEEN 1 AND 200),
  "icon" text NOT NULL CHECK (char_length("icon") BETWEEN 1 AND 20),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("household_id", "kind", "title_key")
);
