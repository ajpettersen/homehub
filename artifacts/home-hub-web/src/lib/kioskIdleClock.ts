// The wall screen's resting clock (owner, 2026-12-16; components/kiosk/KioskIdleClock.tsx): outside the
// school morning and the night clock's hours, the screen rests on a big clock with the date and the weather.
// A touch wakes it to the normal Home and tabs; it goes back to the clock `awakeMinutes` after the last
// touch (Settings → Wall screen → Resting clock, default 15). Anything time-bound (a timer, a reminder due,
// a pop-up, the bus countdown, the doorbell, a camera view, Talk, cooking, the PIN pad) wakes it and keeps it
// awake; its end counts as activity, like a touch.
//
// How it shares the screen:
//   - 10 PM–6 AM the night clock (NIGHT_CLOCK) is the resting screen: the night clock is the idle clock at night.
//   - The school-morning window never rests (even after the view was left for the day): kids are getting ready.
//   - A picture frame with idle timing (Settings → Wall screen → Picture frame) stays the resting screen, as a
//     parent chose it; with schedule-only frames, the clock rests outside those hours.
// Pure, for test/kiosk-idle-clock.test.mjs.

export const IDLE_CLOCK_DEFAULT_MINUTES = 15;
export const IDLE_CLOCK_MIN_MINUTES = 1;
export const IDLE_CLOCK_MAX_MINUTES = 120;

/** The summary's `idleClock.awakeMinutes`: a whole number 1–120, else the default. */
export function awakeMinutesOf(value: unknown): number {
  return typeof value === "number" && Number.isInteger(value) && value >= IDLE_CLOCK_MIN_MINUTES && value <= IDLE_CLOCK_MAX_MINUTES
    ? value : IDLE_CLOCK_DEFAULT_MINUTES;
}

export interface IdleClockInput {
  now: number;
  /** The last real touch; 0 until the first one (so a freshly loaded screen starts resting). */
  lastTouch: number;
  /** The last moment something time-bound was up (a timer, Talk, a pop-up…); 0 if never. */
  lastBusy: number;
  awakeMinutes: number;
  /** The night clock's hours: it has the screen. */
  night: boolean;
  /** Inside the school-morning window (the view up or left for the day). */
  morning: boolean;
  /** A picture frame with idle timing is set up: it's the resting screen instead. */
  frameIdle: boolean;
}

/** Whether the resting clock is due now (anything blocking it is handled by the caller). */
export function idleClockDue(input: IdleClockInput): boolean {
  if (input.night || input.morning || input.frameIdle) return false;
  return input.now - Math.max(input.lastTouch, input.lastBusy) >= awakeMinutesOf(input.awakeMinutes) * 60_000;
}

/** "H 34° · L 21°" for today's high and low, or null without a forecast. */
export function highLowText(weather: { highF?: number | null; lowF?: number | null } | null | undefined): string | null {
  if (!weather || typeof weather.highF !== "number" || typeof weather.lowF !== "number") return null;
  return `H ${Math.round(weather.highF)}° · L ${Math.round(weather.lowF)}°`;
}
