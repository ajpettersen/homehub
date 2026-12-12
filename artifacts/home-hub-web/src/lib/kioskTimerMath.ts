// The wall screen's timer arithmetic, kept free of React so it can be tested.

export interface KioskTimer {
  id: string;
  label: string;
  durationMs: number;
  endsAt: number;
}

/** Taking time off never takes a timer below this: it has to be finished on purpose (Cancel), not by a mis-tap. */
const MIN_LEFT_MS = 1_000;

/**
 * A timer with time added or taken off. Adding to a timer that already ran
 * out snoozes it: it starts again from now, for that long. Taking off time
 * that would leave less than a second does nothing (the button is disabled).
 */
export function adjustTimer(timer: KioskTimer, deltaMs: number, now: number): KioskTimer {
  const left = timer.endsAt - now;
  if (deltaMs > 0) {
    return left <= 0
      ? { ...timer, endsAt: now + deltaMs, durationMs: deltaMs }
      : { ...timer, endsAt: timer.endsAt + deltaMs, durationMs: timer.durationMs + deltaMs };
  }
  if (left + deltaMs < MIN_LEFT_MS) return timer;
  return { ...timer, endsAt: timer.endsAt + deltaMs, durationMs: Math.max(MIN_LEFT_MS, timer.durationMs + deltaMs) };
}

/** Whether `deltaMs` (negative) can come off a timer with `left` to go. */
export function canTakeOff(left: number, deltaMs: number): boolean {
  return left + deltaMs >= MIN_LEFT_MS;
}
