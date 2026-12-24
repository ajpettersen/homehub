-- Home → "For you": something still happening that came back to a parent's
-- Home, and to their phone, after they had read it (lib/comeBackRules.ts,
-- lib/parentAlerts.ts). Only the two that come back on a timer kept here:
-- a thermostat still past its limit (every 4 hours, or at once when it's 5°
-- further past the limit than at the last notice, which is why the reading
-- is kept) and the wall tablet still hot (every hour). Waiting things (kids'
-- asks, a broken connection…) come back each day at 9 AM by the clock and
-- need nothing stored. Per account, like the activity read times: one parent
-- reading an alert never quiets it for the other. `item_key` has a fixed
-- shape ("thermo:42", "tablet:1766570000000"), so nothing anyone typed is
-- stored. Rows for things that ended are deleted on the next pass. New
-- table, additive only; the app reads and writes nothing here until it's
-- applied. Safe to run twice.
CREATE TABLE IF NOT EXISTS "home_item_returns" (
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "clerk_id" text NOT NULL,
  "item_key" text NOT NULL
    CONSTRAINT "home_item_returns_item_key_check" CHECK ("item_key" ~ '^[a-z][a-z0-9:-]{1,59}$'),
  -- The last time it was put in front of this parent (it came back).
  "came_back_at" timestamp with time zone NOT NULL,
  -- The thermostat's reading then, °F (null for the tablet or a thermostat not reporting).
  "reading_f" real,
  PRIMARY KEY ("household_id", "clerk_id", "item_key")
);
