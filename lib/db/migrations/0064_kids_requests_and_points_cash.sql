-- Kids' batch: birthdays for age order, points worth money, reminders and
-- grocery requests kids make at the wall screen. Additive only (two CHECK
-- constraints are widened to allow the new row types). Safe to run twice.

-- Optional, for putting kids in age order (oldest first) on the wall screen.
ALTER TABLE "family_members" ADD COLUMN IF NOT EXISTS "birth_date" date;

-- What a point is worth, per household. NULL (or no row) = points have no
-- money value and can't be moved to a wallet.
CREATE TABLE IF NOT EXISTS "household_point_settings" (
  "household_id" integer PRIMARY KEY REFERENCES "households"("id") ON DELETE CASCADE,
  "cents_per_point" integer,
  "updated_by" text,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "household_point_settings_cents_range" CHECK ("cents_per_point" IS NULL OR "cents_per_point" BETWEEN 1 AND 1000)
);

-- A parent moving points into a kid's wallet: a 'points' credit in the
-- wallet ledger and a matching 'wallet' spend in the points ledger, linked
-- one-to-one. Money stays a record only; nothing is ever paid out.
ALTER TABLE "wallet_transactions" DROP CONSTRAINT IF EXISTS "wallet_transactions_type_check";
ALTER TABLE "wallet_transactions" ADD CONSTRAINT "wallet_transactions_type_check"
  CHECK ("type" IN ('chore_reward', 'manual_credit', 'manual_debit', 'adjustment', 'points'));
ALTER TABLE "wallet_transactions" DROP CONSTRAINT IF EXISTS "wallet_transactions_points_positive";
ALTER TABLE "wallet_transactions" ADD CONSTRAINT "wallet_transactions_points_positive"
  CHECK ("type" <> 'points' OR "amount_cents" > 0);

ALTER TABLE "point_transactions" ADD COLUMN IF NOT EXISTS "wallet_transaction_id" integer
  REFERENCES "wallet_transactions"("id");
ALTER TABLE "point_transactions" DROP CONSTRAINT IF EXISTS "point_transactions_type_check";
ALTER TABLE "point_transactions" ADD CONSTRAINT "point_transactions_type_check"
  CHECK ("type" IN ('chore', 'chore_undo', 'reward', 'adjustment', 'wallet'));
ALTER TABLE "point_transactions" DROP CONSTRAINT IF EXISTS "point_transactions_sign_check";
ALTER TABLE "point_transactions" ADD CONSTRAINT "point_transactions_sign_check" CHECK (
  ("type" = 'chore' AND "points" > 0)
  OR ("type" IN ('chore_undo', 'reward', 'wallet') AND "points" < 0)
  OR ("type" = 'adjustment' AND "points" <> 0)
);
ALTER TABLE "point_transactions" DROP CONSTRAINT IF EXISTS "point_transactions_wallet_link_check";
ALTER TABLE "point_transactions" ADD CONSTRAINT "point_transactions_wallet_link_check"
  CHECK (("type" = 'wallet') = ("wallet_transaction_id" IS NOT NULL));
CREATE UNIQUE INDEX IF NOT EXISTS "point_transactions_wallet_unique"
  ON "point_transactions" ("wallet_transaction_id")
  WHERE "wallet_transaction_id" IS NOT NULL;

-- Who added a reminder: a parent in the app, a kid at the wall screen, or voice.
ALTER TABLE "kiosk_reminders" ADD COLUMN IF NOT EXISTS "source" text NOT NULL DEFAULT 'app';
ALTER TABLE "kiosk_reminders" DROP CONSTRAINT IF EXISTS "kiosk_reminders_source_check";
ALTER TABLE "kiosk_reminders" ADD CONSTRAINT "kiosk_reminders_source_check"
  CHECK ("source" IN ('app', 'screen', 'voice'));

-- A kid asking for something on the grocery list. It joins a real list only
-- when a parent approves it in the app.
CREATE TABLE IF NOT EXISTS "grocery_requests" (
  "id" serial PRIMARY KEY,
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "member_id" integer NOT NULL,
  "text" text NOT NULL,
  "status" text NOT NULL DEFAULT 'pending',
  "list_id" integer REFERENCES "grocery_lists"("id") ON DELETE SET NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "decided_at" timestamp with time zone,
  "decided_by" text,
  CONSTRAINT "grocery_requests_member_household_fk" FOREIGN KEY ("member_id", "household_id")
    REFERENCES "family_members"("id", "household_id") ON DELETE CASCADE,
  CONSTRAINT "grocery_requests_status_check" CHECK ("status" IN ('pending', 'approved', 'declined')),
  CONSTRAINT "grocery_requests_text_length" CHECK (char_length("text") BETWEEN 1 AND 60)
);
CREATE INDEX IF NOT EXISTS "grocery_requests_household_status_idx"
  ON "grocery_requests" ("household_id", "status", "created_at");
