-- Reward goals: the reward each kid is saving for, picked from the
-- household's rewards list in the app. The wall screen shows it with a
-- progress bar; asking for it is the existing reward request (a parent
-- approves). One goal per kid; deleting the reward clears it. Additive only.
-- Safe to run twice.
CREATE TABLE IF NOT EXISTS "kid_reward_goals" (
  "member_id" integer PRIMARY KEY,
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "reward_id" integer NOT NULL REFERENCES "rewards"("id") ON DELETE CASCADE,
  "set_by" text NOT NULL,
  "set_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "kid_reward_goals_member_household_fk" FOREIGN KEY ("member_id", "household_id")
    REFERENCES "family_members"("id", "household_id") ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS "kid_reward_goals_household_idx" ON "kid_reward_goals" ("household_id");
