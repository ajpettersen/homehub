-- Invest compounds daily (api-server lib/walletBuckets.ts payInterestDue,
-- lib/walletBucketMath.ts accrueLot). The owner, 2026-12-18: "Investment
-- account compounds daily, set that number instead of monthly number".
--
-- Additive, on top of 0131 and 0132 (both on production, not edited):
--   1. wallet_bucket_settings.invest_daily_bp: the rate a day in hundredths
--      of a percent (75 = 0.75% a day), backfilled so 30 days of daily
--      compounding equal each household's old "% per 30 days" (25% becomes
--      75, the default 10% becomes 32). invest_rate_pct stays, unread.
--   2. Each Invest lot keeps how many days it has been paid (accrued_days,
--      counted from its last paid 30-day mark, or its deposit when none was
--      paid) and the fraction of a cent it has earned but not yet been paid
--      (interest_carry, in millionths of a cent), so a small lot's
--      under-a-cent days add up instead of rounding to nothing.
--      Lots already here lose nothing at the switch: interest paid at past
--      30-day marks stays, and the days since the last paid mark (since the
--      deposit, before a first mark) are paid daily. The old code only ever
--      paid at marks, so those days were never paid; paid_marks counts every
--      mark the old code passed, even ones worth 0 cents. Once a lot has been
--      paid a day, the entry guard refuses an old 30-day mark on it and a
--      lot guard refuses any change to its paid_marks (an older server moves
--      them even for a mark worth 0 cents); one an older server pays before
--      that moves the lot's start to that mark. So a deploy's overlap can't
--      pay the same days twice, or stop a lot's interest.
--   3. A new entry kind, daily_interest: a lot's share of one day's (or a
--      catch-up's) interest. One wallet 'interest' row per kid per day
--      carries every lot's share, so the kid's history doesn't get a row per
--      lot per day; `mark` is the lot's last day that entry pays, unique per
--      lot. The entry guard checks shares never pass their wallet row, and a
--      check at commit that an interest row is exactly its entries.
-- Safe to run twice: columns and backfills only when they're missing,
-- every check and function replaced. Running 0131 or 0132 again after this
-- would put back their older checks: run this one again after them.
-- Raw SQL only (not in the Drizzle schema), like 0132's columns: don't
-- drizzle-push over it.

-- 1. The daily rate.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'wallet_bucket_settings' AND column_name = 'invest_daily_bp') THEN
    ALTER TABLE "wallet_bucket_settings" ADD COLUMN "invest_daily_bp" integer;
    UPDATE "wallet_bucket_settings"
      SET "invest_daily_bp" = round((power(1 + "invest_rate_pct" / 100.0, 1.0 / 30) - 1) * 10000);
    ALTER TABLE "wallet_bucket_settings" ALTER COLUMN "invest_daily_bp" SET DEFAULT 32;
    ALTER TABLE "wallet_bucket_settings" ALTER COLUMN "invest_daily_bp" SET NOT NULL;
  END IF;
END $$;
ALTER TABLE "wallet_bucket_settings" DROP CONSTRAINT IF EXISTS "wallet_bucket_settings_daily_range";
ALTER TABLE "wallet_bucket_settings" ADD CONSTRAINT "wallet_bucket_settings_daily_range"
  CHECK ("invest_daily_bp" BETWEEN 0 AND 200);

-- 2. Each lot's days paid and carried fraction.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'wallet_invest_lots' AND column_name = 'accrued_days') THEN
    -- Every lot, old or new, starts at 0 days paid: its days count from its
    -- last paid 30-day mark (or its deposit), so no partial month is lost.
    ALTER TABLE "wallet_invest_lots"
      ADD COLUMN "accrued_days" integer NOT NULL DEFAULT 0,
      ADD COLUMN "interest_carry" integer NOT NULL DEFAULT 0;
  END IF;
END $$;
ALTER TABLE "wallet_invest_lots" DROP CONSTRAINT IF EXISTS "wallet_invest_lots_accrued_nonnegative";
ALTER TABLE "wallet_invest_lots" ADD CONSTRAINT "wallet_invest_lots_accrued_nonnegative" CHECK ("accrued_days" >= 0);
ALTER TABLE "wallet_invest_lots" DROP CONSTRAINT IF EXISTS "wallet_invest_lots_carry_range";
ALTER TABLE "wallet_invest_lots" ADD CONSTRAINT "wallet_invest_lots_carry_range" CHECK ("interest_carry" BETWEEN 0 AND 999999);
-- Once a lot has been paid a day, its 30-day marks are closed. An older
-- server passing a mark worth 0 cents skips the entry (refused below anyway)
-- but still moves paid_marks, which would move the lot's start 30 days on
-- and stop its interest for a month.
CREATE OR REPLACE FUNCTION guard_wallet_invest_lot_marks()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD."accrued_days" > 0 AND NEW."paid_marks" IS DISTINCT FROM OLD."paid_marks" THEN
    RAISE EXCEPTION 'invest lot earns daily interest now';
  END IF;
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS wallet_invest_lots_marks_guard ON "wallet_invest_lots";
CREATE TRIGGER wallet_invest_lots_marks_guard
BEFORE UPDATE OF "paid_marks" ON "wallet_invest_lots"
FOR EACH ROW EXECUTE FUNCTION guard_wallet_invest_lot_marks();

-- 3. The daily_interest entry kind.
ALTER TABLE "wallet_bucket_entries" DROP CONSTRAINT IF EXISTS "wallet_bucket_entries_kind_check";
ALTER TABLE "wallet_bucket_entries" ADD CONSTRAINT "wallet_bucket_entries_kind_check"
  CHECK ("kind" IN ('opening', 'split', 'match', 'interest', 'to_spend', 'from_invest', 'donation', 'manual', 'undo',
    'from_spend', 'spend_in', 'daily_interest'));
ALTER TABLE "wallet_bucket_entries" DROP CONSTRAINT IF EXISTS "wallet_bucket_entries_mark_check";
ALTER TABLE "wallet_bucket_entries" ADD CONSTRAINT "wallet_bucket_entries_mark_check"
  CHECK (("kind" IN ('interest', 'daily_interest')) = ("mark" IS NOT NULL AND "mark" >= 1));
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
      AND ("amount_cents" < 0 OR "bucket" = 'spend'))
  OR ("kind" = 'from_spend' AND "bucket" = 'spend' AND "amount_cents" < 0 AND "lot_id" IS NULL AND "wallet_transaction_id" IS NULL)
  OR ("kind" = 'spend_in' AND "bucket" IN ('invest', 'give') AND "amount_cents" > 0 AND "wallet_transaction_id" IS NULL
      AND (("bucket" = 'invest') = ("lot_id" IS NOT NULL)))
);
-- A lot's day is paid once.
CREATE UNIQUE INDEX IF NOT EXISTS "wallet_bucket_entries_daily_interest_unique"
  ON "wallet_bucket_entries" ("lot_id", "mark") WHERE "kind" = 'daily_interest';
-- Each wallet row still belongs to one entry, except a kid's daily interest
-- row, which its lots' shares share (the new index first, then the old one goes).
CREATE UNIQUE INDEX IF NOT EXISTS "wallet_bucket_entries_wallet_unique_but_daily"
  ON "wallet_bucket_entries" ("wallet_transaction_id") WHERE "wallet_transaction_id" IS NOT NULL AND "kind" <> 'daily_interest';
DROP INDEX IF EXISTS "wallet_bucket_entries_wallet_unique";
CREATE INDEX IF NOT EXISTS "wallet_bucket_entries_wallet_idx"
  ON "wallet_bucket_entries" ("wallet_transaction_id") WHERE "wallet_transaction_id" IS NOT NULL;

-- The entry guard from 0132, plus daily_interest: a share of a wallet
-- 'interest' row of the same kid, and all the shares together never more
-- than that row.
CREATE OR REPLACE FUNCTION check_wallet_bucket_entry()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  linked record;
  screen_split record;
  total bigint;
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
  IF NEW."kind" = 'to_spend' AND EXISTS (
    SELECT 1 FROM "wallet_invest_lots" WHERE "id" = NEW."lot_id" AND "unlocks_at" > now()
  ) THEN
    RAISE EXCEPTION 'invest lot is still locked';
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
    -- wall-screen split (or move from Spend) moments after it was made,
    -- before its match is paid, and exactly what it moved in each bucket.
    -- Only a move from Spend's undo puts money back in Spend.
    IF NEW."kind" = 'undo' AND NEW."amount_cents" > 0 AND screen_split."source" <> 'spend' THEN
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
      WHERE "split_id" = NEW."split_id" AND "bucket" = NEW."bucket" AND "kind" IN ('split', 'from_spend', 'spend_in')
        AND "lot_id" IS NOT DISTINCT FROM NEW."lot_id";
      IF total + NEW."amount_cents" <> 0 THEN
        RAISE EXCEPTION 'wallet split undo does not match the split';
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

-- At commit: a wallet 'interest' row is exactly the lot shares linked to it
-- (one for an old 30-day mark, one per lot for a day), so the buckets always
-- add up to the wallet.
CREATE OR REPLACE FUNCTION check_wallet_interest_shares()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  total bigint;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "wallet_transactions" WHERE "id" = NEW."id") THEN
    RETURN NULL;
  END IF;
  SELECT coalesce(sum("amount_cents"), 0) INTO total FROM "wallet_bucket_entries"
  WHERE "wallet_transaction_id" = NEW."id";
  IF total <> NEW."amount_cents" THEN
    RAISE EXCEPTION 'an interest row must be exactly its Invest lot shares';
  END IF;
  RETURN NULL;
END;
$$;
DROP TRIGGER IF EXISTS wallet_transactions_interest_shares ON "wallet_transactions";
CREATE CONSTRAINT TRIGGER wallet_transactions_interest_shares
AFTER INSERT ON "wallet_transactions"
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW WHEN (NEW."type" = 'interest')
EXECUTE FUNCTION check_wallet_interest_shares();
