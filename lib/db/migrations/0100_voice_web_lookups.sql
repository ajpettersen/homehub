-- Settings → Voice → "Let Homie look things up online" (lib/voiceWebLookup.ts).
-- Additive; on by default, like general questions. Until it's applied the
-- server reads the default (on) and saving the switch says it needs this.
ALTER TABLE "kiosk_voice_settings" ADD COLUMN IF NOT EXISTS "web_lookups" boolean NOT NULL DEFAULT true;
