-- The wall screen's school mornings and resting clock (owner, 2026-12-16).
-- Additive only, safe to run twice. Numbered 0129 to leave 0128 to the
-- clock-font PR.
--
-- 1. A routine step can be "only on snowy or cold days" (Kids → Routines):
--    the wall screen shows it only when today's forecast has snow, snow on the
--    ground, or a low under 32°F (api-server lib/weatherWear.ts
--    snowOrColdDay, fixed rules, never AI). NULL = every day, as before.
--    Apply before deploying: every routine read and save names the column.
ALTER TABLE "kid_routine_steps" ADD COLUMN IF NOT EXISTS "only_when" text;
DO $$ BEGIN
  ALTER TABLE "kid_routine_steps" ADD CONSTRAINT "kid_routine_steps_only_when_check"
    CHECK ("only_when" IS NULL OR "only_when" = 'snow_or_cold');
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

-- 2. The school rotation day ("Day 3" of 1–6) when no school calendar names
--    it: a parent says "today is Day N" once (Settings → Calendar & weather →
--    School), and the server counts school days on from there, skipping
--    weekends and the school calendar's days off (lib/schoolRotation.ts). The
--    server moves the anchor forward itself so the count never reaches past
--    what the school calendar remembers. No row = no fallback.
CREATE TABLE IF NOT EXISTS "kiosk_school_rotation" (
  "household_id" integer PRIMARY KEY REFERENCES "households"("id") ON DELETE CASCADE,
  "anchor_date" date NOT NULL,
  "anchor_day" integer NOT NULL
    CONSTRAINT "kiosk_school_rotation_day_check" CHECK ("anchor_day" BETWEEN 1 AND 6),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);

-- 3. The resting clock (wall screen): how long the screen stays awake after
--    the last touch before it goes back to the big clock (Settings → Wall
--    screen → Resting clock). No row = 15 minutes.
CREATE TABLE IF NOT EXISTS "kiosk_idle_clock_settings" (
  "household_id" integer PRIMARY KEY REFERENCES "households"("id") ON DELETE CASCADE,
  "awake_minutes" integer NOT NULL DEFAULT 15
    CONSTRAINT "kiosk_idle_clock_awake_check" CHECK ("awake_minutes" BETWEEN 1 AND 120),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
