// When the gym screen may rest and lock (owner, 2026-12-29): never between 6
// and 10 in the morning, Central, so it can't go idle or lock in the middle of
// a workout. Any other time it does so 10 minutes after the last touch.
//
// Two identical copies: api-server/src/lib/gymHours.ts (the workouts' PIN) and
// home-hub-web/src/lib/gymHours.ts (the resting screen). test:gym-sections
// fails unless they are byte for byte the same. No imports.

/** Rests and locks this long after the last touch. */
export const GYM_IDLE_MS = 10 * 60_000;
export const GYM_AWAKE_ZONE = "America/Chicago";
export const GYM_AWAKE_FROM_HOUR = 6;
export const GYM_AWAKE_TO_HOUR = 10;

const CLOCK = new Intl.DateTimeFormat("en-US", {
  timeZone: GYM_AWAKE_ZONE, hourCycle: "h23", hour: "2-digit", minute: "2-digit", second: "2-digit",
});

/** Milliseconds since midnight on Central clocks (daylight saving included). */
function centralMs(at: number): number {
  const parts = CLOCK.formatToParts(at);
  const part = (type: string) => Number(parts.find(item => item.type === type)?.value ?? 0);
  return ((part("hour") * 60 + part("minute")) * 60 + part("second")) * 1000 + (at % 1000);
}

/** Whether `at` is in the hours it never rests or locks. */
export function gymStaysAwake(at: number): boolean {
  const clock = centralMs(at);
  return clock >= GYM_AWAKE_FROM_HOUR * 3_600_000 && clock < GYM_AWAKE_TO_HOUR * 3_600_000;
}

/**
 * When a screen last touched at `touchedAt` rests and locks: 10 minutes on;
 * or, when the touch or that moment falls in the morning hours, 10 minutes
 * after they end. (The clocks change at 2 AM, never inside them.)
 */
export function gymIdleAt(touchedAt: number): number {
  const idle = touchedAt + GYM_IDLE_MS;
  const inside = gymStaysAwake(idle) ? idle : gymStaysAwake(touchedAt) ? touchedAt : null;
  if (inside === null) return idle;
  return inside + (GYM_AWAKE_TO_HOUR * 3_600_000 - centralMs(inside)) + GYM_IDLE_MS;
}
