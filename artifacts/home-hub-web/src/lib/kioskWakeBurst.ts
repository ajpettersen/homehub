// The "woke too often" pause, counting only false wakes. A TV saying
// something like the name wakes the screen again and again, and what follows
// is transcribed and answered, so a burst of those pauses listening for a
// while. A family really talking to Homie must never trip it (the owner was
// locked out on 2026-12-13): a wake that turned into a real request doesn't
// count. It doesn't clear the false ones either: a TV whose words sometimes
// get answered would otherwise never trip it. A generous limit on all wakes,
// whatever came of them, stays as a backstop.
//
// KioskWake reports each wake (`wakeHeard`), KioskVoice reports how its turn
// went (`wakeTurnWas`), and KioskWake asks `wakePauseDue` after a false one.

type Wake = { at: number; outcome: "pending" | "false" | "real" };

let wakes: Wake[] = [];
const falseWakeListeners = new Set<() => void>();

/** Called after each false wake is reported (KioskWake checks the pause then). */
export function onFalseWake(listener: () => void): () => void {
  falseWakeListeners.add(listener);
  return () => { falseWakeListeners.delete(listener); };
}

/** The name was heard. */
export function wakeHeard(now = Date.now()): void {
  wakes = [...wakes.filter(wake => now - wake.at < 60 * 60_000), { at: now, outcome: "pending" }];
}

/**
 * How the turn after the latest wake went. "false": nobody spoke, what
 * followed wasn't words or was only a closing word (transcription makes
 * "Thank you." of noise), or nothing understood it (unclear, not for me).
 * "real": it was understood, answered or acted on. Returns true when it was
 * the latest wake's first report.
 */
export function wakeTurnWas(outcome: "false" | "real"): boolean {
  const latest = wakes.at(-1);
  if (!latest || latest.outcome !== "pending") return false;
  latest.outcome = outcome;
  if (outcome === "false") falseWakeListeners.forEach(listener => listener());
  return true;
}

/** Every wake, real or not, within the window that pauses it anyway: no family wakes it this often. */
export const ANY_WAKE_BURST = 20;

/**
 * Enough false wakes in the window (or ANY_WAKE_BURST wakes of any kind)
 * that listening should pause.
 */
export function wakePauseDue(limit: number, windowMs: number, now = Date.now()): boolean {
  const recent = wakes.filter(wake => now - wake.at < windowMs);
  if (recent.filter(wake => wake.outcome === "false").length < limit && recent.length < ANY_WAKE_BURST) return false;
  wakes = [];
  return true;
}

/** Tests only. */
export function resetWakeBurst(): void {
  wakes = [];
}
