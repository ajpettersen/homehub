-- Homie's style (Settings → Voice → Homie's style; AJ, 2026-12-23): how the
-- wall screen delivers what it says. null or 'calm' is the warm everyday
-- voice (as before); 'hype' is an original, excited sports-announcer
-- delivery, plus hype cheers. The words spoken never change with it.
--
-- One nullable column, additive only. Safe to run twice. Before this is
-- applied every household reads as calm and saving a style answers 503.
ALTER TABLE "kiosk_voice_settings" ADD COLUMN IF NOT EXISTS "speech_style" text;
