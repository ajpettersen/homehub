-- How the wall screen's timer-done alarm sounds (Settings → Wall screen →
-- Timer alarm). The defaults are what it always did: loud beeps for five
-- minutes, after saying which timer is done. Timers themselves stay on the
-- screen; only this choice is stored.
-- New table, additive only. Safe to run twice.
CREATE TABLE IF NOT EXISTS "kiosk_timer_alarms" (
  "household_id" integer PRIMARY KEY REFERENCES "households"("id") ON DELETE CASCADE,
  "sound" text NOT NULL DEFAULT 'beep'
    CONSTRAINT "kiosk_timer_alarms_sound_check" CHECK ("sound" IN ('beep', 'chime', 'bells', 'rising')),
  "volume" text NOT NULL DEFAULT 'loud'
    CONSTRAINT "kiosk_timer_alarms_volume_check" CHECK ("volume" IN ('quiet', 'normal', 'loud')),
  "ring_seconds" integer NOT NULL DEFAULT 300
    CONSTRAINT "kiosk_timer_alarms_ring_seconds_check" CHECK ("ring_seconds" IN (30, 60, 120, 300)),
  "say_done" boolean NOT NULL DEFAULT true,
  "updated_at" timestamp with time zone NOT NULL DEFAULT now()
);
