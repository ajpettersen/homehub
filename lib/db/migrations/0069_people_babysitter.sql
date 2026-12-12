-- People get a main group (Family, Neighbors, Babysitters, Other) and an
-- optional address; the wall screen gets a Babysitter tab. Additive only.

ALTER TABLE "people" ADD COLUMN IF NOT EXISTS "category" text NOT NULL DEFAULT 'other';
ALTER TABLE "people" ADD COLUMN IF NOT EXISTS "address" text;
DO $$ BEGIN
  ALTER TABLE "people" ADD CONSTRAINT "people_category_check"
    CHECK ("category" IN ('family', 'neighbor', 'babysitter', 'other'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Sort existing people by the labels they already have. Only touches rows
-- still on the default, so rerunning it never undoes a parent's choice.
UPDATE "people" SET "category" = 'neighbor'
  WHERE "category" = 'other' AND ("groups" && ARRAY['House neighbors', 'Neighbors', 'Neighbor']);
UPDATE "people" SET "category" = 'babysitter'
  WHERE "category" = 'other' AND ("groups" && ARRAY['Babysitter', 'Babysitters', 'Sitter']);
UPDATE "people" SET "category" = 'family'
  WHERE "category" = 'other' AND ("groups" && ARRAY['Family']);

CREATE TABLE IF NOT EXISTS "babysitter_info" (
  "household_id" integer PRIMARY KEY REFERENCES "households"("id") ON DELETE CASCADE,
  "sections" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "contacts" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "show_911" boolean NOT NULL DEFAULT true,
  "show_poison_control" boolean NOT NULL DEFAULT true,
  "shown_mode" text NOT NULL DEFAULT 'off',
  "shown_until" timestamp with time zone,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "babysitter_info_shown_mode_check" CHECK ("shown_mode" IN ('off', 'on', 'until'))
);
