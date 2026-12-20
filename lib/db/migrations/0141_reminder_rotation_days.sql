-- Reminders that repeat on school rotation days ("Wings" every Day 3; the
-- owner, 2026-12-20). A third kind of repeat next to weekdays (`days`) and one
-- date (`on_date`): a bit mask of Day 1–6 (Day 1 = 1 … Day 6 = 32). Such a
-- reminder goes off on a date only when that date is a school day with a
-- known rotation day in the mask (lib/schoolRotation.ts rotationDaysOn).
--
-- Its own table, keyed by the reminder, so every existing read and insert of
-- kiosk_reminders works the same before and after this (an insert names every
-- column the code knows, so a new column there would break them all until
-- this ran). Rows go with their reminder.
--
-- A rotation reminder's own row has days = 0 and on_date NULL, which the old
-- "repeat or once" check refused; it becomes "never both". The server checks
-- that each reminder has exactly one of weekdays, one date or rotation days.
-- Additive: nothing is dropped but that looser-than-before check. Safe to run twice.
CREATE TABLE IF NOT EXISTS "kiosk_reminder_rotations" (
  "reminder_id" integer PRIMARY KEY REFERENCES "kiosk_reminders"("id") ON DELETE CASCADE,
  "household_id" integer NOT NULL REFERENCES "households"("id") ON DELETE CASCADE,
  "rotation_days" integer NOT NULL,
  "created_at" timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT "kiosk_reminder_rotations_days_range" CHECK ("rotation_days" BETWEEN 1 AND 63)
);
CREATE INDEX IF NOT EXISTS "kiosk_reminder_rotations_household_idx" ON "kiosk_reminder_rotations" ("household_id");

ALTER TABLE "kiosk_reminders" DROP CONSTRAINT IF EXISTS "kiosk_reminders_repeat_or_once";
ALTER TABLE "kiosk_reminders" DROP CONSTRAINT IF EXISTS "kiosk_reminders_not_both";
ALTER TABLE "kiosk_reminders" ADD CONSTRAINT "kiosk_reminders_not_both" CHECK (NOT ("days" > 0 AND "on_date" IS NOT NULL));
