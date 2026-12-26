-- Rewards that are money (AJ, 2026-12-26). A reward may carry dollars: when a
-- parent approves a kid's request for it (or gives it), the stars are spent
-- and the same amount goes into the kid's wallet, in one transaction. Before
-- this, approving a "$10" reward only took the stars.
--
-- rewards.wallet_cents: what it pays into the wallet; null = not money.
-- reward_requests.wallet_cents: that amount copied when the kid asked, like
-- title and cost. reward_requests.wallet_transaction_id: the wallet row that
-- paid it, so one request can never be paid twice.
--
-- Additive only; no existing reward or request changes. Safe to run twice.
-- Apply before deploying: the code selects these columns.
ALTER TABLE "rewards" ADD COLUMN IF NOT EXISTS "wallet_cents" integer;
ALTER TABLE "reward_requests" ADD COLUMN IF NOT EXISTS "wallet_cents" integer;
ALTER TABLE "reward_requests" ADD COLUMN IF NOT EXISTS "wallet_transaction_id" integer
  REFERENCES "wallet_transactions"("id");

ALTER TABLE "rewards" DROP CONSTRAINT IF EXISTS "rewards_wallet_cents_range";
ALTER TABLE "rewards" ADD CONSTRAINT "rewards_wallet_cents_range"
  CHECK ("wallet_cents" IS NULL OR "wallet_cents" BETWEEN 1 AND 100000);
ALTER TABLE "reward_requests" DROP CONSTRAINT IF EXISTS "reward_requests_wallet_cents_range";
ALTER TABLE "reward_requests" ADD CONSTRAINT "reward_requests_wallet_cents_range"
  CHECK ("wallet_cents" IS NULL OR "wallet_cents" BETWEEN 1 AND 100000);
-- Only an approved request for a money reward is ever paid.
ALTER TABLE "reward_requests" DROP CONSTRAINT IF EXISTS "reward_requests_wallet_link_check";
ALTER TABLE "reward_requests" ADD CONSTRAINT "reward_requests_wallet_link_check"
  CHECK ("wallet_transaction_id" IS NULL OR ("status" = 'approved' AND "wallet_cents" IS NOT NULL));
CREATE UNIQUE INDEX IF NOT EXISTS "reward_requests_wallet_unique"
  ON "reward_requests" ("wallet_transaction_id") WHERE "wallet_transaction_id" IS NOT NULL;
