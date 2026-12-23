-- Taxes on kids' wallets, and opened Invest money into Give (api-server
-- lib/walletBuckets.ts, lib/walletYearTax.ts, lib/walletBucketMath.ts). The
-- owner, 2026-12-23: "25% cap gains, donations are a write off". Money is a
-- record only: a tax takes money out of the kid's wallet and pays nobody.
--
-- Additive, on top of 0131, 0132 and 0137 (all on production, not edited):
--   1. Two rates a parent sets in Kids → Wallet (whole percent, 0 = off,
--      both 25 by default): invest_tax_pct, the tax on growth when opened
--      Invest money moves to Spend, and income_tax_pct, the yearly tax on
--      what a kid earned.
--   2. Growth tax. When opened Invest money moves out of a lot, the part
--      that is growth (the lot's interest not already moved out, shared
--      out in proportion to what's taken) is written on the move's entry
--      (growth_cents), so a later move never counts the same growth twice.
--      Moving to Spend pays invest_tax_pct of that growth: a 'tax' entry in
--      Spend, linked to a wallet 'tax' row and to the move's ask (every move
--      to Spend has one now; a parent's own move gets an approved one), at
--      most one per ask. A lot carries the fraction of a cent of tax it
--      still owes (tax_carry, millionths of a cent, like interest_carry).
--   3. Opened Invest money into Give, tax-free: 'to_give' out of the lot
--      (with its growth_cents) and 'invest_in' into Give, matched like any
--      money put in Give. From the wall screen it's a wall_screen_splits row
--      with source 'invest', so its 15 s Undo puts the money (and its
--      growth) back in the lot before the match is paid. An undo may now
--      come back into an Invest lot, and a move across several lots is
--      undone lot by lot (the undo index is per lot).
--   4. The yearly tax: one wallet_tax_bills row per kid per year (unique),
--      worked out once the household's Dec 31 has ended, from 2027 on:
--      income_tax_pct of what the kid earned that year (paid chores and
--      stars turned into money) less their own donations, never below 0.
--      A bill over 0 is a wallet 'tax' row and a 'year_tax' entry in Spend,
--      which may take Spend below zero (the kid owes it). Bills are never
--      changed or removed, except by the member merge or with the kid.
--   5. At commit, every wallet 'tax' row has exactly its one entry, so the
--      buckets still add up to the wallet.
-- Safe to run twice: columns and tables only when missing, every check,
-- index and function replaced. Running 0131, 0132 or 0137 again after this
-- would put back their older checks: run this one again after them.
-- Raw SQL only (not in the Drizzle schema), like 0132's and 0137's columns,
-- except the wallet_transactions checks, which the schema mirrors: don't
-- drizzle-push over it.

-- 1. The two rates.
ALTER TABLE "wallet_bucket_settings" ADD COLUMN IF NOT EXISTS "invest_tax_pct" integer NOT NULL DEFAULT 25;
ALTER TABLE "wallet_bucket_settings" ADD COLUMN IF NOT EXISTS "income_tax_pct" integer NOT NULL DEFAULT 25;
ALTER TABLE "wallet_bucket_settings" DROP CONSTRAINT IF EXISTS "wallet_bucket_settings_tax_range";
ALTER TABLE "wallet_bucket_settings" ADD CONSTRAINT "wallet_bucket_settings_tax_range"
  CHECK ("invest_tax_pct" BETWEEN 0 AND 100 AND "income_tax_pct" BETWEEN 0 AND 100);

-- 2. Each lot's carried fraction of growth tax, and each move's growth.
ALTER TABLE "wallet_invest_lots" ADD COLUMN IF NOT EXISTS "tax_carry" integer NOT NULL DEFAULT 0;
ALTER TABLE "wallet_invest_lots" DROP CONSTRAINT IF EXISTS "wallet_invest_lots_tax_carry_range";
ALTER TABLE "wallet_invest_lots" ADD CONSTRAINT "wallet_invest_lots_tax_carry_range" CHECK ("tax_carry" BETWEEN 0 AND 999999);
ALTER TABLE "wallet_bucket_entries" ADD COLUMN IF NOT EXISTS "growth_cents" integer;
ALTER TABLE "wallet_bucket_entries" DROP CONSTRAINT IF EXISTS "wallet_bucket_entries_growth_check";
ALTER TABLE "wallet_bucket_entries" ADD CONSTRAINT "wallet_bucket_entries_growth_check" CHECK (
  "growth_cents" IS NULL
  OR ("kind" IN ('to_spend', 'to_give') AND "growth_cents" BETWEEN 0 AND -"amount_cents")
  OR ("kind" = 'undo' AND "bucket" = 'invest' AND "growth_cents" BETWEEN -"amount_cents" AND 0)
);

-- 4. The yearly bills (before the entry checks, which name the table).
CREATE TABLE IF NOT EXISTS "wallet_tax_bills" (
  "id" serial PRIMARY KEY,
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "member_id" integer NOT NULL,
  "tax_year" integer NOT NULL,
  -- How it was worked out: what counted as earned, the kid's own donations
  -- written off, what was left, the rate then, and the bill.
  "earned_cents" integer NOT NULL,
  "donated_cents" integer NOT NULL,
  "taxable_cents" integer NOT NULL,
  "rate_pct" integer NOT NULL,
  "bill_cents" integer NOT NULL,
  -- The wallet 'tax' row taking it out of Spend; none for a bill of 0.
  "wallet_transaction_id" integer UNIQUE REFERENCES "wallet_transactions"("id") ON DELETE CASCADE,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "wallet_tax_bills_member_household_fk" FOREIGN KEY ("member_id", "household_id")
    REFERENCES "family_members"("id", "household_id") ON DELETE CASCADE,
  CONSTRAINT "wallet_tax_bills_year_check" CHECK ("tax_year" BETWEEN 2027 AND 9999),
  CONSTRAINT "wallet_tax_bills_amounts_check" CHECK (
    "earned_cents" >= 0 AND "donated_cents" >= 0 AND "taxable_cents" >= 0
    AND "rate_pct" BETWEEN 0 AND 100 AND "bill_cents" >= 0 AND "bill_cents" <= "taxable_cents"),
  CONSTRAINT "wallet_tax_bills_wallet_check" CHECK (("bill_cents" > 0) = ("wallet_transaction_id" IS NOT NULL))
);
-- Once per kid per year, however many servers run the job.
CREATE UNIQUE INDEX IF NOT EXISTS "wallet_tax_bills_once"
  ON "wallet_tax_bills" ("household_id", "member_id", "tax_year");
-- A bill is kept as written: it is what makes a year's tax happen once, so
-- nothing changes or removes it, except
--   - removing the kid or the household (the foreign keys' cascade);
--   - the member merge (lib/memberMerge.ts, with the homehub.member_merge
--     setting 'drop>keep' that 0072 introduced): it may move a bill from
--     the dropped copy to the kept member (member_id alone, within the
--     household) when the kept member has none for that year, or delete
--     the dropped copy's bill when the kept member has one for that year
--     (the kept member's stays; the money the dropped copy's took stays
--     taken, its wallet row and entry move over with the rest).
CREATE OR REPLACE FUNCTION prevent_wallet_tax_bill_change()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  merging text := coalesce(current_setting('homehub.member_merge', true), '');
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF NOT EXISTS (SELECT 1 FROM "households" WHERE "id" = OLD."household_id")
      OR NOT EXISTS (SELECT 1 FROM "family_members" WHERE "id" = OLD."member_id" AND "household_id" = OLD."household_id")
    THEN
      RETURN OLD;
    END IF;
    IF merging ~ '^[0-9]+>[0-9]+$'
      AND split_part(merging, '>', 1) = OLD."member_id"::text
      AND EXISTS (
        SELECT 1 FROM "wallet_tax_bills" k
        WHERE k."household_id" = OLD."household_id" AND k."tax_year" = OLD."tax_year"
          AND k."member_id"::text = split_part(merging, '>', 2)
      )
    THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'yearly tax bills are kept';
  END IF;
  IF merging = OLD."member_id"::text || '>' || NEW."member_id"::text
    AND (to_jsonb(NEW) - 'member_id') = (to_jsonb(OLD) - 'member_id')
    AND EXISTS (SELECT 1 FROM "family_members" WHERE "id" = NEW."member_id" AND "household_id" = NEW."household_id")
  THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'yearly tax bills are kept';
END;
$$;
DROP TRIGGER IF EXISTS wallet_tax_bills_guard ON "wallet_tax_bills";
CREATE TRIGGER wallet_tax_bills_guard
BEFORE UPDATE OR DELETE ON "wallet_tax_bills"
FOR EACH ROW EXECUTE FUNCTION prevent_wallet_tax_bill_change();

-- The wallet's 'tax' rows: money going out.
ALTER TABLE "wallet_transactions" DROP CONSTRAINT IF EXISTS "wallet_transactions_type_check";
ALTER TABLE "wallet_transactions" ADD CONSTRAINT "wallet_transactions_type_check"
  CHECK ("type" IN ('chore_reward', 'manual_credit', 'manual_debit', 'adjustment', 'points', 'interest', 'match', 'donation', 'tax'));
ALTER TABLE "wallet_transactions" DROP CONSTRAINT IF EXISTS "wallet_transactions_bucket_sign_check";
ALTER TABLE "wallet_transactions" ADD CONSTRAINT "wallet_transactions_bucket_sign_check"
  CHECK (("type" NOT IN ('interest', 'match') OR "amount_cents" > 0) AND ("type" NOT IN ('donation', 'tax') OR "amount_cents" < 0));

-- 3. Opened Invest money into Give at the wall screen.
ALTER TABLE "wallet_screen_splits" DROP CONSTRAINT IF EXISTS "wallet_screen_splits_source_check";
ALTER TABLE "wallet_screen_splits" ADD CONSTRAINT "wallet_screen_splits_source_check" CHECK ("source" IN ('split', 'spend', 'invest'));

-- The new kinds:
--   to_give   opened Invest money leaving a lot for Give (growth_cents: its growth) ...
--   invest_in ... and arriving in Give (matched like any money put in Give)
--   tax       the growth tax of one move to Spend (wallet 'tax' row, the move's ask)
--   year_tax  a year's bill (wallet 'tax' row, its wallet_tax_bills row); Spend may go below zero
ALTER TABLE "wallet_bucket_entries" DROP CONSTRAINT IF EXISTS "wallet_bucket_entries_kind_check";
ALTER TABLE "wallet_bucket_entries" ADD CONSTRAINT "wallet_bucket_entries_kind_check"
  CHECK ("kind" IN ('opening', 'split', 'match', 'interest', 'to_spend', 'from_invest', 'donation', 'manual', 'undo',
    'from_spend', 'spend_in', 'daily_interest', 'to_give', 'invest_in', 'tax', 'year_tax'));
ALTER TABLE "wallet_bucket_entries" DROP CONSTRAINT IF EXISTS "wallet_bucket_entries_shape_check";
ALTER TABLE "wallet_bucket_entries" ADD CONSTRAINT "wallet_bucket_entries_shape_check" CHECK (
  ("kind" = 'opening' AND "bucket" = 'spend' AND "lot_id" IS NULL AND "wallet_transaction_id" IS NULL AND "split_id" IS NULL)
  OR ("kind" = 'split' AND "amount_cents" > 0 AND "wallet_transaction_id" IS NULL
      AND (("bucket" = 'invest') = ("lot_id" IS NOT NULL)))
  OR ("kind" = 'match' AND "bucket" = 'give' AND "amount_cents" > 0 AND "lot_id" IS NULL AND "wallet_transaction_id" IS NOT NULL)
  OR ("kind" IN ('interest', 'daily_interest') AND "bucket" = 'invest' AND "amount_cents" > 0 AND "lot_id" IS NOT NULL
      AND "wallet_transaction_id" IS NOT NULL AND "split_id" IS NULL)
  OR ("kind" = 'to_spend' AND "bucket" = 'invest' AND "amount_cents" < 0 AND "lot_id" IS NOT NULL AND "wallet_transaction_id" IS NULL AND "split_id" IS NULL)
  OR ("kind" = 'from_invest' AND "bucket" = 'spend' AND "amount_cents" > 0 AND "lot_id" IS NULL AND "wallet_transaction_id" IS NULL AND "split_id" IS NULL)
  OR ("kind" = 'donation' AND "bucket" = 'give' AND "amount_cents" < 0 AND "lot_id" IS NULL AND "wallet_transaction_id" IS NOT NULL AND "split_id" IS NULL)
  OR ("kind" = 'manual' AND "bucket" = 'spend' AND "lot_id" IS NULL AND "wallet_transaction_id" IS NOT NULL AND "split_id" IS NULL)
  OR ("kind" = 'undo' AND "amount_cents" <> 0 AND "split_id" IS NOT NULL AND "wallet_transaction_id" IS NULL
      AND (("bucket" = 'invest') = ("lot_id" IS NOT NULL))
      AND ("amount_cents" < 0 OR "bucket" IN ('spend', 'invest')))
  OR ("kind" = 'from_spend' AND "bucket" = 'spend' AND "amount_cents" < 0 AND "lot_id" IS NULL AND "wallet_transaction_id" IS NULL)
  OR ("kind" = 'spend_in' AND "bucket" IN ('invest', 'give') AND "amount_cents" > 0 AND "wallet_transaction_id" IS NULL
      AND (("bucket" = 'invest') = ("lot_id" IS NOT NULL)))
  OR ("kind" = 'to_give' AND "bucket" = 'invest' AND "amount_cents" < 0 AND "lot_id" IS NOT NULL AND "wallet_transaction_id" IS NULL
      AND "growth_cents" IS NOT NULL)
  OR ("kind" = 'invest_in' AND "bucket" = 'give' AND "amount_cents" > 0 AND "lot_id" IS NULL AND "wallet_transaction_id" IS NULL)
  OR ("kind" = 'tax' AND "bucket" = 'spend' AND "amount_cents" < 0 AND "lot_id" IS NULL AND "wallet_transaction_id" IS NOT NULL
      AND "split_id" IS NULL AND "invest_request_id" IS NOT NULL)
  OR ("kind" = 'year_tax' AND "bucket" = 'spend' AND "amount_cents" < 0 AND "lot_id" IS NULL AND "wallet_transaction_id" IS NOT NULL
      AND "split_id" IS NULL AND "invest_request_id" IS NULL)
);
-- One growth tax per move to Spend.
CREATE UNIQUE INDEX IF NOT EXISTS "wallet_bucket_entries_tax_unique"
  ON "wallet_bucket_entries" ("invest_request_id") WHERE "kind" = 'tax';
-- An undo per bucket of a wall-screen move, and per lot in Invest (a move
-- into Give may take from several lots). The new index first, then the old one goes.
CREATE UNIQUE INDEX IF NOT EXISTS "wallet_bucket_entries_split_undo_lot_unique"
  ON "wallet_bucket_entries" ("split_id", "bucket", coalesce("lot_id", 0)) WHERE "kind" = 'undo';
DROP INDEX IF EXISTS "wallet_bucket_entries_split_undo_unique";

-- The entry guard from 0137, plus:
--   - 'tax' and 'year_tax' are linked to a wallet 'tax' row of the same
--     amount; a growth tax belongs to a move to Spend already made (its
--     'from_invest', same ask, at least as big), a year's tax to its bill;
--   - nothing leaves a locked lot for Give either, and a move's growth is
--     never more than the lot's growth not already moved out;
--   - an undo puts money back into Spend only for a move from Spend, and
--     into an Invest lot only for a move from Invest (with its growth).
CREATE OR REPLACE FUNCTION check_wallet_bucket_entry()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  linked record;
  screen_split record;
  total bigint;
  growth_left bigint;
BEGIN
  IF NEW."wallet_transaction_id" IS NOT NULL THEN
    SELECT "household_id", "member_id", "amount_cents", "type" INTO linked
    FROM "wallet_transactions" WHERE "id" = NEW."wallet_transaction_id";
    IF linked IS NULL
      OR linked."household_id" <> NEW."household_id"
      OR linked."member_id" <> NEW."member_id"
    THEN
      RAISE EXCEPTION 'wallet bucket entry does not match its wallet row';
    END IF;
    IF NEW."kind" = 'daily_interest' THEN
      IF linked."type" <> 'interest' THEN
        RAISE EXCEPTION 'wallet bucket entry does not match its wallet row';
      END IF;
      SELECT coalesce(sum("amount_cents"), 0) INTO total FROM "wallet_bucket_entries"
      WHERE "wallet_transaction_id" = NEW."wallet_transaction_id";
      IF total + NEW."amount_cents" > linked."amount_cents" THEN
        RAISE EXCEPTION 'interest shares pass their wallet row';
      END IF;
    ELSIF linked."amount_cents" <> NEW."amount_cents"
      OR NOT (
        (NEW."kind" = 'interest' AND linked."type" = 'interest')
        OR (NEW."kind" = 'match' AND linked."type" = 'match')
        OR (NEW."kind" = 'donation' AND linked."type" = 'donation')
        OR (NEW."kind" = 'manual' AND linked."type" IN ('manual_credit', 'manual_debit', 'adjustment'))
        OR (NEW."kind" IN ('tax', 'year_tax') AND linked."type" = 'tax')
      )
    THEN
      RAISE EXCEPTION 'wallet bucket entry does not match its wallet row';
    END IF;
  END IF;
  IF NEW."lot_id" IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM "wallet_invest_lots"
    WHERE "id" = NEW."lot_id" AND "member_id" = NEW."member_id" AND "household_id" = NEW."household_id"
  ) THEN
    RAISE EXCEPTION 'wallet bucket entry names another kid''s lot';
  END IF;
  -- An older server (a deploy's overlap) may still pay a 30-day mark, but
  -- never on a lot already earning daily: those days would be paid twice.
  IF NEW."kind" = 'interest' AND EXISTS (
    SELECT 1 FROM "wallet_invest_lots" WHERE "id" = NEW."lot_id" AND "accrued_days" > 0
  ) THEN
    RAISE EXCEPTION 'invest lot earns daily interest now';
  END IF;
  -- Moving out of Spend: never more than Spend holds.
  IF NEW."kind" = 'from_spend' THEN
    SELECT coalesce(sum("amount_cents"), 0) INTO total FROM "wallet_bucket_entries"
    WHERE "household_id" = NEW."household_id" AND "member_id" = NEW."member_id" AND "bucket" = 'spend';
    IF total + NEW."amount_cents" < 0 THEN
      RAISE EXCEPTION 'spend bucket cannot go below zero';
    END IF;
  END IF;
  -- Invest money stays put until its lot unlocks.
  IF NEW."kind" IN ('to_spend', 'to_give') AND EXISTS (
    SELECT 1 FROM "wallet_invest_lots" WHERE "id" = NEW."lot_id" AND "unlocks_at" > now()
  ) THEN
    RAISE EXCEPTION 'invest lot is still locked';
  END IF;
  -- A move's growth: never more than the lot earned and hasn't moved out yet.
  IF NEW."kind" IN ('to_spend', 'to_give') AND coalesce(NEW."growth_cents", 0) > 0 THEN
    SELECT coalesce(sum(CASE WHEN "kind" IN ('interest', 'daily_interest') THEN "amount_cents" ELSE 0 END), 0)
      - coalesce(sum("growth_cents"), 0) INTO growth_left
    FROM "wallet_bucket_entries" WHERE "lot_id" = NEW."lot_id";
    IF NEW."growth_cents" > growth_left THEN
      RAISE EXCEPTION 'more growth than the invest lot earned';
    END IF;
  END IF;
  -- A growth tax: on a move to Spend already made (same ask, same kid), never more than it.
  IF NEW."kind" = 'tax' THEN
    SELECT coalesce(sum("amount_cents"), 0) INTO total FROM "wallet_bucket_entries"
    WHERE "invest_request_id" = NEW."invest_request_id" AND "kind" = 'from_invest'
      AND "household_id" = NEW."household_id" AND "member_id" = NEW."member_id";
    IF total <= 0 OR total + NEW."amount_cents" < 0 THEN
      RAISE EXCEPTION 'growth tax does not fit its move';
    END IF;
  END IF;
  -- A year's tax: exactly its bill.
  IF NEW."kind" = 'year_tax' AND NOT EXISTS (
    SELECT 1 FROM "wallet_tax_bills"
    WHERE "wallet_transaction_id" = NEW."wallet_transaction_id" AND "household_id" = NEW."household_id"
      AND "member_id" = NEW."member_id" AND "bill_cents" = -NEW."amount_cents"
  ) THEN
    RAISE EXCEPTION 'year tax does not match its bill';
  END IF;
  IF NEW."split_id" IS NOT NULL THEN
    SELECT * INTO screen_split FROM "wallet_screen_splits" WHERE "id" = NEW."split_id";
    IF NOT FOUND
      OR screen_split."household_id" <> NEW."household_id"
      OR screen_split."member_id" <> NEW."member_id"
    THEN
      RAISE EXCEPTION 'wallet bucket entry names another kid''s split';
    END IF;
    -- A split's match is paid only if it wasn't undone, and only its amount.
    IF NEW."kind" = 'match' AND (screen_split."undone_at" IS NOT NULL OR NEW."amount_cents" <> screen_split."match_cents") THEN
      RAISE EXCEPTION 'wallet split match does not fit its split';
    END IF;
    -- The one way money leaves Give other than a donation: undoing a
    -- wall-screen split or move moments after it was made, before its
    -- match is paid, and exactly what it moved in each bucket (and lot).
    -- Only a move from Spend's undo puts money back in Spend, and only a
    -- move from Invest's back in its lots.
    IF NEW."kind" = 'undo' AND NEW."amount_cents" > 0 AND NOT (
      (NEW."bucket" = 'spend' AND screen_split."source" = 'spend')
      OR (NEW."bucket" = 'invest' AND screen_split."source" = 'invest')
    ) THEN
      RAISE EXCEPTION 'wallet split undo does not match the split';
    END IF;
    IF NEW."kind" = 'undo' THEN
      IF screen_split."matched_at" IS NOT NULL
        OR screen_split."created_at" < now() - interval '30 seconds'
        OR EXISTS (SELECT 1 FROM "wallet_bucket_entries" WHERE "split_id" = NEW."split_id" AND "kind" = 'match')
      THEN
        RAISE EXCEPTION 'wallet split can no longer be undone';
      END IF;
      SELECT coalesce(sum("amount_cents"), 0) INTO total FROM "wallet_bucket_entries"
      WHERE "split_id" = NEW."split_id" AND "bucket" = NEW."bucket"
        AND "kind" IN ('split', 'from_spend', 'spend_in', 'to_give', 'invest_in')
        AND "lot_id" IS NOT DISTINCT FROM NEW."lot_id";
      IF total + NEW."amount_cents" <> 0 THEN
        RAISE EXCEPTION 'wallet split undo does not match the split';
      END IF;
      -- Money back into a lot brings its growth back with it.
      IF NEW."lot_id" IS NOT NULL THEN
        SELECT coalesce(sum("growth_cents"), 0) INTO total FROM "wallet_bucket_entries"
        WHERE "split_id" = NEW."split_id" AND "lot_id" = NEW."lot_id" AND "kind" = 'to_give';
        IF total + coalesce(NEW."growth_cents", 0) <> 0 THEN
          RAISE EXCEPTION 'wallet split undo does not match the split';
        END IF;
      END IF;
    END IF;
  END IF;
  IF NEW."bucket" = 'give' AND NEW."amount_cents" < 0 THEN
    SELECT coalesce(sum("amount_cents"), 0) INTO total FROM "wallet_bucket_entries"
    WHERE "household_id" = NEW."household_id" AND "member_id" = NEW."member_id" AND "bucket" = 'give';
    IF total + NEW."amount_cents" < 0 THEN
      RAISE EXCEPTION 'give bucket cannot go below zero';
    END IF;
  END IF;
  IF NEW."lot_id" IS NOT NULL AND NEW."amount_cents" < 0 THEN
    SELECT coalesce(sum("amount_cents"), 0) INTO total FROM "wallet_bucket_entries" WHERE "lot_id" = NEW."lot_id";
    IF total + NEW."amount_cents" < 0 THEN
      RAISE EXCEPTION 'invest lot cannot go below zero';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS wallet_bucket_entries_check ON "wallet_bucket_entries";
CREATE TRIGGER wallet_bucket_entries_check
BEFORE INSERT ON "wallet_bucket_entries"
FOR EACH ROW EXECUTE FUNCTION check_wallet_bucket_entry();

-- 5. At commit: a wallet 'tax' row is exactly its one entry (a growth tax
-- or a year's tax), so the buckets add up to the wallet.
CREATE OR REPLACE FUNCTION check_wallet_tax_entry()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "wallet_transactions" WHERE "id" = NEW."id") THEN
    RETURN NULL;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM "wallet_bucket_entries"
    WHERE "wallet_transaction_id" = NEW."id" AND "kind" IN ('tax', 'year_tax') AND "amount_cents" = NEW."amount_cents"
  ) THEN
    RAISE EXCEPTION 'a tax row must be exactly its Spend entry';
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS wallet_transactions_tax_entry ON "wallet_transactions";
CREATE CONSTRAINT TRIGGER wallet_transactions_tax_entry
AFTER INSERT ON "wallet_transactions"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW WHEN (NEW."type" = 'tax')
EXECUTE FUNCTION check_wallet_tax_entry();
