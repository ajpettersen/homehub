-- "Move from Spend" (api-server lib/walletBuckets.ts moveFromSpend,
-- routes/walletBuckets.ts, routes/kioskMoney.ts): a kid (at the wall
-- screen) or a parent (in the app) moves money already in Spend into
-- Invest (a new lot, locked like any deposit) and/or Give (matched by the
-- parents like a split; after that it leaves only as a donation).
--
-- Additive, on top of 0131 (which is on production and not edited):
--   - two entry kinds: from_spend (Spend going down) and spend_in (Invest
--     or Give going up from Spend);
--   - wall_screen_splits.source says whether a wall-screen row is a split
--     of To split or a move from Spend, so its 15 s Undo can put the money
--     back in Spend;
--   - the entry trigger keeps Spend from going below zero on a move, and
--     lets an undo put money back into Spend only for a move.
-- Safe to run twice: every statement replaces or skips what's there.

ALTER TABLE "wallet_screen_splits" ADD COLUMN IF NOT EXISTS "source" text NOT NULL DEFAULT 'split';
ALTER TABLE "wallet_screen_splits" DROP CONSTRAINT IF EXISTS "wallet_screen_splits_source_check";
ALTER TABLE "wallet_screen_splits" ADD CONSTRAINT "wallet_screen_splits_source_check" CHECK ("source" IN ('split', 'spend'));

ALTER TABLE "wallet_bucket_entries" DROP CONSTRAINT IF EXISTS "wallet_bucket_entries_kind_check";
ALTER TABLE "wallet_bucket_entries" ADD CONSTRAINT "wallet_bucket_entries_kind_check"
  CHECK ("kind" IN ('opening', 'split', 'match', 'interest', 'to_spend', 'from_invest', 'donation', 'manual', 'undo', 'from_spend', 'spend_in'));
ALTER TABLE "wallet_bucket_entries" DROP CONSTRAINT IF EXISTS "wallet_bucket_entries_shape_check";
ALTER TABLE "wallet_bucket_entries" ADD CONSTRAINT "wallet_bucket_entries_shape_check" CHECK (
  ("kind" = 'opening' AND "bucket" = 'spend' AND "lot_id" IS NULL AND "wallet_transaction_id" IS NULL AND "split_id" IS NULL)
  OR ("kind" = 'split' AND "amount_cents" > 0 AND "wallet_transaction_id" IS NULL
      AND (("bucket" = 'invest') = ("lot_id" IS NOT NULL)))
  OR ("kind" = 'match' AND "bucket" = 'give' AND "amount_cents" > 0 AND "lot_id" IS NULL AND "wallet_transaction_id" IS NOT NULL)
  OR ("kind" = 'interest' AND "bucket" = 'invest' AND "amount_cents" > 0 AND "lot_id" IS NOT NULL AND "wallet_transaction_id" IS NOT NULL AND "split_id" IS NULL)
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

-- The entry guard from 0131, plus the two rules above.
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
      OR linked."amount_cents" <> NEW."amount_cents"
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

-- A parent's limit on moves out of Spend at the wall screen (Kids → Wallet,
-- lib/walletBuckets.ts wallMoveRule; the app is never limited, and splits
-- of To split aren't either):
--   none: no limit (the default, the owner's choice);
--   cap:  at most wall_move_limit_cents moved out of Spend per kid in any
--         24 hours at the wall;
--   pin:  once a kid's wall moves in 24 hours (that one included) pass
--         wall_move_limit_cents, the wall screen's exit PIN is needed.
-- Raw SQL only, like wallet_screen_splits.source (not in the Drizzle schema).
ALTER TABLE "wallet_bucket_settings" ADD COLUMN IF NOT EXISTS "wall_move_rule" text NOT NULL DEFAULT 'none';
ALTER TABLE "wallet_bucket_settings" ADD COLUMN IF NOT EXISTS "wall_move_limit_cents" integer;
ALTER TABLE "wallet_bucket_settings" DROP CONSTRAINT IF EXISTS "wallet_bucket_settings_wall_move_check";
ALTER TABLE "wallet_bucket_settings" ADD CONSTRAINT "wallet_bucket_settings_wall_move_check" CHECK (
  ("wall_move_rule" = 'none' AND "wall_move_limit_cents" IS NULL)
  OR ("wall_move_rule" IN ('cap', 'pin') AND "wall_move_limit_cents" IS NOT NULL AND "wall_move_limit_cents" BETWEEN 100 AND 100000)
);
