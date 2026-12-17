-- Spend, Invest and Give buckets for each kid's wallet (api-server
-- lib/walletBuckets.ts, routes/walletBuckets.ts, routes/kioskMoney.ts).
-- Money stays a record only: nothing pays anyone.
--
-- How it fits the existing ledger: `wallet_transactions` stays the whole
-- wallet (the sum is everything the kid has). `wallet_bucket_entries` says
-- how much of it sits in Spend, Invest and Give; whatever isn't in a bucket
-- is "To split", so money that comes in the old ways (a paid chore approved,
-- stars moved to the wallet, a parent adding money) lands in To split
-- without those code paths changing. Interest, the parents' Give match and
-- donations are new wallet_transactions types, each linked one-to-one to its
-- bucket entry.
--
-- Additive only: new tables, two widened CHECK constraints on
-- wallet_transactions. Safe to run twice: each kid's existing balance is put
-- in Spend once, only when the entries table is created here (no unique
-- index for it: merging two kids' copies keeps both openings).

-- 1. The household's choices (Kids → Wallet, parents only). No row = the
--    defaults: 10% per 30 days, locked 30 days, Give matched 100%, stars
--    never turned into money automatically.
CREATE TABLE IF NOT EXISTS "wallet_bucket_settings" (
  "household_id" integer PRIMARY KEY REFERENCES "households"("id") ON DELETE CASCADE,
  "invest_rate_pct" integer NOT NULL DEFAULT 10
    CONSTRAINT "wallet_bucket_settings_rate_range" CHECK ("invest_rate_pct" BETWEEN 0 AND 50),
  "invest_lock_days" integer NOT NULL DEFAULT 30
    CONSTRAINT "wallet_bucket_settings_lock_range" CHECK ("invest_lock_days" BETWEEN 1 AND 365),
  "give_match_pct" integer NOT NULL DEFAULT 100
    CONSTRAINT "wallet_bucket_settings_match_range" CHECK ("give_match_pct" BETWEEN 0 AND 300),
  -- Every N stars a kid can spend become money (at cents_per_point) in To split.
  "stars_every" integer
    CONSTRAINT "wallet_bucket_settings_stars_range" CHECK ("stars_every" IS NULL OR "stars_every" BETWEEN 1 AND 100000),
  "updated_by" text,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);

-- 2. New wallet_transactions types: interest paid on Invest, the parents'
--    Give match, and a donation out of Give.
ALTER TABLE "wallet_transactions" DROP CONSTRAINT IF EXISTS "wallet_transactions_type_check";
ALTER TABLE "wallet_transactions" ADD CONSTRAINT "wallet_transactions_type_check"
  CHECK ("type" IN ('chore_reward', 'manual_credit', 'manual_debit', 'adjustment', 'points', 'interest', 'match', 'donation'));
ALTER TABLE "wallet_transactions" DROP CONSTRAINT IF EXISTS "wallet_transactions_bucket_sign_check";
ALTER TABLE "wallet_transactions" ADD CONSTRAINT "wallet_transactions_bucket_sign_check"
  CHECK (("type" NOT IN ('interest', 'match') OR "amount_cents" > 0) AND ("type" <> 'donation' OR "amount_cents" < 0));

-- 3. Each deposit into Invest is a lot: locked until unlocks_at, earning
--    interest at every 30-day mark from deposited_at. paid_marks is the last
--    mark the interest job has dealt with (the entries' unique index is what
--    makes each mark pay once).
CREATE TABLE IF NOT EXISTS "wallet_invest_lots" (
  "id" serial PRIMARY KEY,
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "member_id" integer NOT NULL,
  "principal_cents" integer NOT NULL CONSTRAINT "wallet_invest_lots_principal_positive" CHECK ("principal_cents" > 0),
  "deposited_at" timestamp with time zone NOT NULL DEFAULT now(),
  "unlocks_at" timestamp with time zone NOT NULL,
  "paid_marks" integer NOT NULL DEFAULT 0 CONSTRAINT "wallet_invest_lots_marks_nonnegative" CHECK ("paid_marks" >= 0),
  CONSTRAINT "wallet_invest_lots_member_household_fk" FOREIGN KEY ("member_id", "household_id")
    REFERENCES "family_members"("id", "household_id") ON DELETE CASCADE,
  CONSTRAINT "wallet_invest_lots_unlock_after_deposit" CHECK ("unlocks_at" > "deposited_at")
);
CREATE INDEX IF NOT EXISTS "wallet_invest_lots_member_idx"
  ON "wallet_invest_lots" ("household_id", "member_id", "deposited_at");

-- 4. A kid asking (at the wall screen) to move unlocked Invest money to
--    Spend. Moves nothing until a parent approves it in the app.
CREATE TABLE IF NOT EXISTS "wallet_invest_requests" (
  "id" serial PRIMARY KEY,
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "member_id" integer NOT NULL,
  "amount_cents" integer NOT NULL CONSTRAINT "wallet_invest_requests_amount_positive" CHECK ("amount_cents" > 0),
  "status" text NOT NULL DEFAULT 'pending'
    CONSTRAINT "wallet_invest_requests_status_check" CHECK ("status" IN ('pending', 'approved', 'declined')),
  "source" text NOT NULL DEFAULT 'screen'
    CONSTRAINT "wallet_invest_requests_source_check" CHECK ("source" IN ('screen', 'app')),
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "decided_at" timestamp with time zone,
  "decided_by" text,
  CONSTRAINT "wallet_invest_requests_member_household_fk" FOREIGN KEY ("member_id", "household_id")
    REFERENCES "family_members"("id", "household_id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "wallet_invest_requests_household_status_idx"
  ON "wallet_invest_requests" ("household_id", "status", "created_at");

-- 5. How much of the wallet sits in each bucket. Rows are never changed.
--    kind:
--      opening      a kid's balance on the day buckets arrived, in Spend
--      split        To split money a kid (or parent) put in a bucket
--      match        the parents' Give match (wallet 'match' row)
--      interest     Invest interest for one lot at one 30-day mark (wallet 'interest' row)
--      to_spend     unlocked Invest money leaving a lot ...
--      from_invest  ... and arriving in Spend
--      donation     a donation out of Give (wallet 'donation' row): the only way out of Give
--      manual       a parent adding or taking money in Spend (wallet manual_credit/manual_debit/adjustment row)
DO $$
BEGIN
  IF to_regclass('wallet_bucket_entries') IS NULL THEN
    CREATE TABLE "wallet_bucket_entries" (
      "id" serial PRIMARY KEY,
      "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
      "member_id" integer NOT NULL,
      "bucket" text NOT NULL CONSTRAINT "wallet_bucket_entries_bucket_check" CHECK ("bucket" IN ('spend', 'invest', 'give')),
      "amount_cents" integer NOT NULL CONSTRAINT "wallet_bucket_entries_nonzero" CHECK ("amount_cents" <> 0),
      "kind" text NOT NULL CONSTRAINT "wallet_bucket_entries_kind_check"
        CHECK ("kind" IN ('opening', 'split', 'match', 'interest', 'to_spend', 'from_invest', 'donation', 'manual')),
      "lot_id" integer REFERENCES "wallet_invest_lots"("id") ON DELETE CASCADE,
      "mark" integer,
      "wallet_transaction_id" integer REFERENCES "wallet_transactions"("id") ON DELETE CASCADE,
      "invest_request_id" integer REFERENCES "wallet_invest_requests"("id") ON DELETE CASCADE,
      "created_by" text NOT NULL,
      "created_at" timestamp with time zone NOT NULL DEFAULT now(),
      CONSTRAINT "wallet_bucket_entries_member_household_fk" FOREIGN KEY ("member_id", "household_id")
        REFERENCES "family_members"("id", "household_id") ON DELETE CASCADE,
      -- Which bucket each kind may touch, and which way.
      CONSTRAINT "wallet_bucket_entries_shape_check" CHECK (
        ("kind" = 'opening' AND "bucket" = 'spend' AND "lot_id" IS NULL AND "wallet_transaction_id" IS NULL)
        OR ("kind" = 'split' AND "amount_cents" > 0 AND "wallet_transaction_id" IS NULL
            AND (("bucket" = 'invest') = ("lot_id" IS NOT NULL)))
        OR ("kind" = 'match' AND "bucket" = 'give' AND "amount_cents" > 0 AND "lot_id" IS NULL AND "wallet_transaction_id" IS NOT NULL)
        OR ("kind" = 'interest' AND "bucket" = 'invest' AND "amount_cents" > 0 AND "lot_id" IS NOT NULL AND "wallet_transaction_id" IS NOT NULL)
        OR ("kind" = 'to_spend' AND "bucket" = 'invest' AND "amount_cents" < 0 AND "lot_id" IS NOT NULL AND "wallet_transaction_id" IS NULL)
        OR ("kind" = 'from_invest' AND "bucket" = 'spend' AND "amount_cents" > 0 AND "lot_id" IS NULL AND "wallet_transaction_id" IS NULL)
        OR ("kind" = 'donation' AND "bucket" = 'give' AND "amount_cents" < 0 AND "lot_id" IS NULL AND "wallet_transaction_id" IS NOT NULL)
        OR ("kind" = 'manual' AND "bucket" = 'spend' AND "lot_id" IS NULL AND "wallet_transaction_id" IS NOT NULL)
      ),
      CONSTRAINT "wallet_bucket_entries_mark_check" CHECK (("kind" = 'interest') = ("mark" IS NOT NULL AND "mark" >= 1))
    );
    CREATE INDEX "wallet_bucket_entries_member_idx"
      ON "wallet_bucket_entries" ("household_id", "member_id", "bucket");
    CREATE INDEX "wallet_bucket_entries_lot_idx"
      ON "wallet_bucket_entries" ("lot_id") WHERE "lot_id" IS NOT NULL;
    -- Each lot's interest is paid once per 30-day mark.
    CREATE UNIQUE INDEX "wallet_bucket_entries_interest_unique"
      ON "wallet_bucket_entries" ("lot_id", "mark") WHERE "kind" = 'interest';
    -- Each wallet row (interest, match, donation, manual) belongs to one entry.
    CREATE UNIQUE INDEX "wallet_bucket_entries_wallet_unique"
      ON "wallet_bucket_entries" ("wallet_transaction_id") WHERE "wallet_transaction_id" IS NOT NULL;
    -- An approved ask moves money once.
    CREATE UNIQUE INDEX "wallet_bucket_entries_request_unique"
      ON "wallet_bucket_entries" ("invest_request_id") WHERE "invest_request_id" IS NOT NULL AND "kind" = 'from_invest';

    -- Existing balances keep working: each kid's whole wallet today goes in Spend.
    INSERT INTO "wallet_bucket_entries" ("household_id", "member_id", "bucket", "amount_cents", "kind", "created_by")
    SELECT w."household_id", w."member_id", 'spend', sum(w."amount_cents")::integer, 'opening', 'migration 0131'
    FROM "wallet_transactions" w
    JOIN "family_members" m ON m."id" = w."member_id" AND m."household_id" = w."household_id"
    GROUP BY w."household_id", w."member_id"
    HAVING sum(w."amount_cents") <> 0;
  END IF;
END $$;

-- 6. The database's own guards on bucket entries.
--    a) Linked wallet rows must match: same kid, same amount, the right type.
--    b) Give and each Invest lot can never go below zero, and Give only ever
--       goes down by a donation (the shape check above).
--    Writers already hold the kid's family_members row lock, so these sums
--    can't race.
CREATE OR REPLACE FUNCTION check_wallet_bucket_entry()
RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  linked record;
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

--    c) Entries never change, like wallet_transactions: removal only with
--       the kid or household, and a member merge (lib/memberMerge.ts) may
--       move member_id alone, exactly as migration 0072 allows the wallet.
CREATE OR REPLACE FUNCTION prevent_wallet_bucket_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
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
  RAISE EXCEPTION 'wallet bucket entries are immutable';
END;
$$;
DROP TRIGGER IF EXISTS wallet_bucket_entries_immutable ON "wallet_bucket_entries";
CREATE TRIGGER wallet_bucket_entries_immutable
BEFORE UPDATE OR DELETE ON "wallet_bucket_entries"
FOR EACH ROW EXECUTE FUNCTION prevent_wallet_bucket_mutation();
