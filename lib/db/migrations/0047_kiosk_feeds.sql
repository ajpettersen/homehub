ALTER TABLE "kiosk_settings" ADD COLUMN IF NOT EXISTS "calendars_encrypted" text;
ALTER TABLE "kiosk_settings" ADD COLUMN IF NOT EXISTS "location_name" text;
ALTER TABLE "kiosk_settings" ADD COLUMN IF NOT EXISTS "latitude" double precision;
ALTER TABLE "kiosk_settings" ADD COLUMN IF NOT EXISTS "longitude" double precision;
