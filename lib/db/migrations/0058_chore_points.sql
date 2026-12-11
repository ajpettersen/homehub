-- Reward points for chores. Additive only.
-- chores.points already exists (default 10); this adds the ledger, the
-- rewards parents set up, and kids' requests for them.

CREATE TABLE IF NOT EXISTS "rewards" (
  "id" serial PRIMARY KEY,
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "title" text NOT NULL,
  "cost" integer NOT NULL,
  "created_by" text NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "rewards_cost_range" CHECK ("cost" BETWEEN 1 AND 100000),
  CONSTRAINT "rewards_title_length" CHECK (char_length("title") BETWEEN 1 AND 60)
);
CREATE INDEX IF NOT EXISTS "rewards_household_idx" ON "rewards" ("household_id");

-- A kid asking for a reward. Spends nothing until a parent approves it.
CREATE TABLE IF NOT EXISTS "reward_requests" (
  "id" serial PRIMARY KEY,
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "member_id" integer NOT NULL,
  "reward_id" integer REFERENCES "rewards"("id") ON DELETE SET NULL,
  "title" text NOT NULL,
  "cost" integer NOT NULL,
  "status" text NOT NULL DEFAULT 'pending',
  "source" text NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "decided_at" timestamp with time zone,
  "decided_by" text,
  CONSTRAINT "reward_requests_member_household_fk" FOREIGN KEY ("member_id", "household_id")
    REFERENCES "family_members"("id", "household_id") ON DELETE CASCADE,
  CONSTRAINT "reward_requests_status_check" CHECK ("status" IN ('pending', 'approved', 'declined')),
  CONSTRAINT "reward_requests_source_check" CHECK ("source" IN ('screen', 'app')),
  CONSTRAINT "reward_requests_cost_positive" CHECK ("cost" > 0)
);
CREATE INDEX IF NOT EXISTS "reward_requests_household_status_idx"
  ON "reward_requests" ("household_id", "status", "created_at");
CREATE UNIQUE INDEX IF NOT EXISTS "reward_requests_one_pending"
  ON "reward_requests" ("member_id", "reward_id")
  WHERE "status" = 'pending' AND "reward_id" IS NOT NULL;

-- Every change to a kid's points; the balance is the sum. Rows are never edited.
CREATE TABLE IF NOT EXISTS "point_transactions" (
  "id" serial PRIMARY KEY,
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "member_id" integer NOT NULL,
  "points" integer NOT NULL,
  "type" text NOT NULL,
  "description" text NOT NULL,
  "chore_id" integer REFERENCES "chores"("id") ON DELETE SET NULL,
  "occurrence_key" text,
  "reward_request_id" integer REFERENCES "reward_requests"("id"),
  "reverses_id" integer REFERENCES "point_transactions"("id"),
  "created_by" text NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "point_transactions_member_household_fk" FOREIGN KEY ("member_id", "household_id")
    REFERENCES "family_members"("id", "household_id") ON DELETE CASCADE,
  CONSTRAINT "point_transactions_type_check"
    CHECK ("type" IN ('chore', 'chore_undo', 'reward', 'adjustment')),
  CONSTRAINT "point_transactions_sign_check" CHECK (
    ("type" = 'chore' AND "points" > 0)
    OR ("type" IN ('chore_undo', 'reward') AND "points" < 0)
    OR ("type" = 'adjustment' AND "points" <> 0)
  ),
  CONSTRAINT "point_transactions_undo_link_check"
    CHECK (("type" = 'chore_undo') = ("reverses_id" IS NOT NULL)),
  CONSTRAINT "point_transactions_reward_link_check"
    CHECK (("type" = 'reward') = ("reward_request_id" IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS "point_transactions_household_member_created_idx"
  ON "point_transactions" ("household_id", "member_id", "created_at");
-- A chore completion earns once...
CREATE UNIQUE INDEX IF NOT EXISTS "point_transactions_chore_occurrence_unique"
  ON "point_transactions" ("chore_id", "occurrence_key")
  WHERE "type" = 'chore' AND "chore_id" IS NOT NULL;
-- ...and is taken back at most once.
CREATE UNIQUE INDEX IF NOT EXISTS "point_transactions_reverses_unique"
  ON "point_transactions" ("reverses_id")
  WHERE "reverses_id" IS NOT NULL;
-- A reward request is paid for at most once.
CREATE UNIQUE INDEX IF NOT EXISTS "point_transactions_reward_request_unique"
  ON "point_transactions" ("reward_request_id")
  WHERE "reward_request_id" IS NOT NULL;
