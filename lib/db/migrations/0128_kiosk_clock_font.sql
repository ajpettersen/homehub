-- The wall screen's clock font (Settings → Wall screen → How it looks →
-- Clock font): which of the bundled faces the clocks and countdowns use
-- (api-server lib/kioskClockFont.ts). One row per household; no row means the
-- default ("block"). The font files ship with the web app, never a CDN.
-- New table, additive only. Safe to run twice.
CREATE TABLE IF NOT EXISTS "kiosk_clock_fonts" (
  "household_id" integer PRIMARY KEY REFERENCES "households"("id") ON DELETE CASCADE,
  "font" text NOT NULL
    CONSTRAINT "kiosk_clock_fonts_font_check" CHECK ("font" IN ('block', 'tall', 'clear', 'rounded')),
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
