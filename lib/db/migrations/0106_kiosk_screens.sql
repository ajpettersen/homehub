-- Paired screens with a role (Settings → Wall screen → Screens). Each paired
-- browser gets a random screen id inside its signed pairing cookie; the role
-- lives only here, so a screen can't change its own. "home" is the kitchen
-- wall screen; "workout" is the gym screen that shows only today's workouts
-- for the adults in member_ids. Screens paired before this table existed keep
-- working as "home" and get a row the next time they open.
-- New table, additive only. Safe to run twice.
CREATE TABLE IF NOT EXISTS "kiosk_screens" (
  "id" text PRIMARY KEY
    CONSTRAINT "kiosk_screens_id_check" CHECK ("id" ~ '^[A-Za-z0-9_-]{16,64}$'),
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "name" text NOT NULL
    CONSTRAINT "kiosk_screens_name_check" CHECK (char_length("name") BETWEEN 1 AND 40),
  "role" text NOT NULL DEFAULT 'home'
    CONSTRAINT "kiosk_screens_role_check" CHECK ("role" IN ('home', 'workout')),
  -- Workout screens: whose workouts it shows (parents of the household).
  "member_ids" integer[] NOT NULL DEFAULT '{}',
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  "last_seen_at" timestamp with time zone,
  -- Removed in Settings: the row stays so the screen's cookie (or an old
  -- cookie's derived id) can never bring it back. Deleted after 400 days,
  -- by when every cookie that could name it has expired.
  "removed_at" timestamp with time zone
);
ALTER TABLE "kiosk_screens" ADD COLUMN IF NOT EXISTS "removed_at" timestamp with time zone;
CREATE INDEX IF NOT EXISTS "kiosk_screens_household_idx" ON "kiosk_screens" ("household_id");
