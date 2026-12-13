// The wall screen's timer arithmetic, kept free of React so it can be tested.

export interface KioskTimer {
  id: string;
  label: string;
  durationMs: number;
  endsAt: number;
  /** Set when another timer with the same label was running as this one started ("Timer 2"); never changes after. */
  number?: number;
}

/**
 * The number a new timer gets: none if no timer with its label is running,
 * otherwise the lowest from 2 up not already in use, so two "Timer"s read
 * "Timer" and "Timer 2" and nothing is renamed while it runs.
 */
export function nextTimerNumber(timers: KioskTimer[], label: string): number | undefined {
  const same = timers.filter(timer => timer.label === label);
  if (same.length === 0) return undefined;
  const used = new Set(same.map(timer => timer.number ?? 1));
  let number = 2;
  while (used.has(number)) number += 1;
  return number;
}

/** What a timer is called on screen: "Timer", "Timer 2", "Pasta", "Pasta 2". */
export function timerTitle(timer: KioskTimer): string {
  return timer.number ? `${timer.label} ${timer.number}` : timer.label;
}

/** For buttons' accessible names: "Timer 2", "Pasta timer" (never "Timer timer"). */
export function timerAriaName(timer: KioskTimer): string {
  return timer.label === "Timer" ? timerTitle(timer) : `${timerTitle(timer)} timer`;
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
