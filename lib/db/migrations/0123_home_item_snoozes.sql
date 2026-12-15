-- Home → "For you": a "Needs a look" item a person hid for today
-- (routes/homeSnoozes.ts, lib/homeSnoozes.ts). Those items leave by
-- themselves once they're dealt with, so they get no "done", only "not
-- today". Per account: one parent hiding a kid's ask never hides it for the
-- other. `item_key` is from a fixed shape ("activity:<id>" or a named Home
-- row like "maintenance-overdue"); `hidden_until` is the end of that
-- person's day, at most 36 hours ahead. Expired rows are deleted on the next
-- hide. New table, additive only. Safe to run twice.
CREATE TABLE IF NOT EXISTS "home_item_snoozes" (
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "clerk_id" text NOT NULL,
  "item_key" text NOT NULL
    CONSTRAINT "home_item_snoozes_item_key_check" CHECK ("item_key" ~ '^[a-z][a-z0-9:-]{1,39}$'),
  "hidden_until" timestamp with time zone NOT NULL,
  PRIMARY KEY ("household_id", "clerk_id", "item_key")
);
