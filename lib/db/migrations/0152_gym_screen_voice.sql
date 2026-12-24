-- A gym screen's own voice (Settings → Wall screen → Screens, a Workout
-- screen's Voice and Style; AJ, 2026-12-24: a different voice on the little
-- Homie than the kitchen's, or the same). The gym screen says one kind of
-- line: a kid's congratulations when they finish their workout ("Nice job,
-- Holden! One star.").
--
-- - speech_voice: one of the OpenAI voices the kitchen offers (Settings →
--   Voice → Speaking voice), or 'tablet' (the wall screen app's own voice).
-- - speech_style: 'calm' or 'hype' (Homie's style, as
--   kiosk_voice_settings.speech_style).
--
-- null in either is "Same as the kitchen": the screen follows whatever the
-- kitchen has chosen (kiosk_voice_settings), now and after it changes. The
-- server checks a value against its own lists before saving; the database
-- only keeps them short lowercase words. Removed with the screen, like the
-- rest of the row.
--
-- Two nullable columns, additive only. Safe to run twice. Before this is
-- applied every gym screen speaks like the kitchen and saving answers 503.
ALTER TABLE "kiosk_gym_settings" ADD COLUMN IF NOT EXISTS "speech_voice" text
  CONSTRAINT "kiosk_gym_settings_speech_voice_check" CHECK ("speech_voice" IS NULL OR "speech_voice" ~ '^[a-z]{1,20}$');
ALTER TABLE "kiosk_gym_settings" ADD COLUMN IF NOT EXISTS "speech_style" text
  CONSTRAINT "kiosk_gym_settings_speech_style_check" CHECK ("speech_style" IS NULL OR "speech_style" ~ '^[a-z]{1,20}$');
