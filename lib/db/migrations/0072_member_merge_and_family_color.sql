-- 1. Merging duplicate family members (lib/memberMerge.ts) moves wallet
--    entries to the member being kept. Wallet entries stay unchangeable
--    otherwise: an update is allowed only inside a merge transaction that
--    named exactly this move (set_config('homehub.member_merge', 'old>new',
--    true)), only to a member of the same household, and only when nothing
--    but member_id changes. Replacing the function changes nothing stored.
CREATE OR REPLACE FUNCTION prevent_wallet_transaction_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- Cascading removal with its household/member is lifecycle cleanup, not a
  -- ledger mutation. Standalone updates and deletes remain forbidden.
  IF TG_OP = 'DELETE'
    AND NOT EXISTS (SELECT 1 FROM "households" WHERE "id" = OLD."household_id")
  THEN
    RETURN OLD;
  END IF;
  IF TG_OP = 'DELETE'
    AND NOT EXISTS (
      SELECT 1 FROM "family_members"
      WHERE "id" = OLD."member_id" AND "household_id" = OLD."household_id"
    )
  THEN
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE'
    AND coalesce(current_setting('homehub.member_merge', true), '') = OLD."member_id"::text || '>' || NEW."member_id"::text
    AND (to_jsonb(NEW) - 'member_id') = (to_jsonb(OLD) - 'member_id')
    AND EXISTS (
      SELECT 1 FROM "family_members"
      WHERE "id" = NEW."member_id" AND "household_id" = NEW."household_id"
    )
  THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'wallet transactions are immutable';
END;
$$;

-- 2. The household's "Family" colour, for calendar events that are for
--    everyone (lib/calendarPeople.ts). A new table: until it exists, or with
--    no row, the default colour is used.
CREATE TABLE IF NOT EXISTS "household_family_settings" (
  "household_id" integer PRIMARY KEY REFERENCES "households"("id") ON DELETE CASCADE,
  "family_color" text NOT NULL CHECK ("family_color" ~ '^#[0-9A-Fa-f]{6}$'),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
