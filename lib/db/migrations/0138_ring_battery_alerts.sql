-- Ring camera battery alerts (api-server lib/ringBatteryWatch.ts). A parent
-- gets one phone alert when a Ring camera's battery runs low (20% or less),
-- once per low spell, and Home → For you → Needs a look lists it until it's
-- charged (40% or more). The spells themselves are Home → Activity rows
-- (kind 'ring.battery-low'), so nothing else needs a table.
-- Additive: one new column.
--
-- parent_alert_settings.ring_battery: each parent's own switch for the phone
-- alert (Settings → Notifications → What to tell me → Ring camera batteries),
-- on by default. Only if 0121 is in. Before this runs the switch reads as on
-- and saving leaves it out.
-- Safe to run twice.

DO $$
BEGIN
  IF to_regclass('public.parent_alert_settings') IS NOT NULL THEN
    ALTER TABLE "parent_alert_settings" ADD COLUMN IF NOT EXISTS "ring_battery" boolean NOT NULL DEFAULT true;
  END IF;
END $$;
