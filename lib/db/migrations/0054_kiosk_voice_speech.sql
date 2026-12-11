-- Which voice the wall screen talks in (null = the default voice).
ALTER TABLE "kiosk_voice_settings" ADD COLUMN IF NOT EXISTS "speech_voice" text;
