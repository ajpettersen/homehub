-- Each kid's recess times for the wall screen's school morning card
-- (Settings → Calendar & weather → School morning): a map of family member id
-- to up to two "HH:MM" times, e.g. {"12": ["11:30", "13:30"], "14": []}.
-- A kid with no entry uses the household's older single recess_time, if one
-- was saved; an empty list means that kid gets no recess line.
-- Additive only. Safe to run twice.
ALTER TABLE "kiosk_school_settings" ADD COLUMN IF NOT EXISTS "kid_recesses" jsonb NOT NULL DEFAULT '{}'::jsonb;
