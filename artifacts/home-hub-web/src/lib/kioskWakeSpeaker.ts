// Whose taught voice said the wake name, as the wake listener guessed it
// (public/kiosk-wake/voices.js): only an opaque key from the server and
// whether the listener was sure. Kept for the one Talk turn that wake
// starts, and sent with that turn's /command; the server maps it back and
// uses it only as a label (a grocery ask's asker, a "remind me" reminder,
// "who am I?"). Never a name, and replaced by the next wake.
export interface WakeSpeaker { key: string; sure: boolean }

const KEY_SHAPE = /^[A-Za-z0-9_-]{16,64}$/;

let last: { at: number; speaker: WakeSpeaker | null } | null = null;

function clean(value: unknown): WakeSpeaker | null {
  if (!value || typeof value !== "object") return null;
  const { key, sure } = value as { key?: unknown; sure?: unknown };
  return typeof key === "string" && KEY_SHAPE.test(key) && typeof sure === "boolean" ? { key, sure } : null;
}

/** A wake the page acted on: `at` is the same time noteWakeHeard got. */
export function noteWakeSpeaker(at: number, speaker: unknown): void {
  last = { at, speaker: clean(speaker) };
}

/** The guess for the wake heard at `at` (from recentWake), or null. */
export function speakerForWake(at: number | null): WakeSpeaker | null {
  return at !== null && last !== null && last.at === at ? last.speaker : null;
}
