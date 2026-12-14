-- Falling snow and rain behind the wall screen's Home while it's snowing or
-- raining now (components/kiosk/KioskWeatherEffect.tsx,
-- lib/kioskWeatherEffects.ts). A household admin turns it off in Settings →
-- Wall screen → Snow and rain. No row means on.
-- New table, additive only. Safe to run twice.
CREATE TABLE IF NOT EXISTS "kiosk_weather_effect_settings" (
  "household_id" integer PRIMARY KEY REFERENCES "households"("id") ON DELETE CASCADE,
  "enabled" boolean NOT NULL DEFAULT true,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
