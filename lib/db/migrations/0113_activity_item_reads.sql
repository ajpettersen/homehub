-- Home → Activity: one item a person marked read on its own (routes/activity.ts,
-- lib/activityFeed.ts). Per account, so one parent clearing an item never
-- clears it for the other. read_at is kept so a grouped item that grows
-- again ("3 more items to Groceries") comes back as new. Rows go with their
-- activity item, which is pruned after 30 days. New table, additive only.
-- Safe to run twice.
CREATE TABLE IF NOT EXISTS "household_activity_item_reads" (
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "clerk_id" text NOT NULL,
  "activity_id" integer NOT NULL REFERENCES "household_activity"("id") ON DELETE CASCADE,
  "read_at" timestamp with time zone NOT NULL DEFAULT now(),
  PRIMARY KEY ("household_id", "clerk_id", "activity_id")
);
CREATE INDEX IF NOT EXISTS "household_activity_item_reads_activity" ON "household_activity_item_reads" ("activity_id");
