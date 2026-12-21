// Whose taught voice said the wake name, as the wake listener guessed it
// (public/kiosk-wake/voices.js): only an opaque key from the server and
// whether the listener was sure. Kept for the one Talk turn that wake
// starts, and sent with that turn's /command; the server maps it back and
// uses it only as a label (a grocery ask's asker, a "remind me" reminder,
// "who am I?"). Never a name, and replaced by the next wake.
export interface WakeSpeaker { key: string; sure: boolean }

const KEY_SHAPE = /^[A-Za-z0-9_-]{16,64}$/;

/**
 * How close the taught voices came on that wake, for the server log (numbers
 * only, never a voice):
 *  - voiceBestRatio: how near anyone's second look came to waking it
 *    (voices.js closeness()). A wake by a taught voice is under 1, but under
 *    1 doesn't mean a taught voice woke it: guess() also measures stretches
 *    push() never looked at, and runs while the taught voices are turned off.
 *    Whether one did is `voiceWakeCount`. Before 2026-12-21's PR #282 this
 *    was the best person's second-look fit over their own limit, so older
 *    values can't be compared with newer ones.
 *  - voiceFirstRatio: the best person's first look over their limit.
 *  - voiceMargin: how much worse the next person fit the same stretch.
 */
export interface WakeVoiceFit { voiceBestRatio: number; voiceFirstRatio: number; voiceMargin: number }

let last: { at: number; speaker: WakeSpeaker | null; fit: WakeVoiceFit | null } | null = null;

function clean(value: unknown): WakeSpeaker | null {
  if (!value || typeof value !== "object") return null;
  const { key, sure } = value as { key?: unknown; sure?: unknown };
  return typeof key === "string" && KEY_SHAPE.test(key) && typeof sure === "boolean" ? { key, sure } : null;
}

const ratio = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 99 ? Math.round(value * 100) / 100 : null);

function cleanFit(value: unknown): WakeVoiceFit | null {
  if (!value || typeof value !== "object") return null;
  const { best, first, margin } = value as { best?: unknown; first?: unknown; margin?: unknown };
  const [b, f, m] = [ratio(best), ratio(first), ratio(margin)];
  return b !== null && f !== null && m !== null ? { voiceBestRatio: b, voiceFirstRatio: f, voiceMargin: m } : null;
}

/** A wake the page acted on: `at` is the same time noteWakeHeard got. */
export function noteWakeSpeaker(at: number, speaker: unknown, fit?: unknown): void {
  last = { at, speaker: clean(speaker), fit: cleanFit(fit) };
}

/** How close the taught voices came on the wake heard at `at`, or null (none taught, or another wake). */
export function voiceFitForWake(at: number | null): WakeVoiceFit | null {
  return at !== null && last !== null && last.at === at ? last.fit : null;
}

/** The guess for the wake heard at `at` (from recentWake), or null. */
export function speakerForWake(at: number | null): WakeSpeaker | null {
  return at !== null && last !== null && last.at === at ? last.speaker : null;
}
