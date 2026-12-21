// The "woke too often" pause, counting only false wakes. A TV saying
// something like the name wakes the screen again and again, and what follows
// is transcribed and answered, so a burst of those pauses listening for a
// while. A family really talking to Homie must never trip it (the owner was
// locked out on 2026-12-13): a wake that turned into a real request doesn't
// count. It doesn't clear the false ones either: a TV whose words sometimes
// get answered would otherwise never trip it. A generous limit on all wakes,
// whatever came of them, stays as a backstop.
//
// Talk closed by hand before it did anything counts as false too. On
// 2026-12-21 a loose taught voice woke the screen 14 times in 13 minutes and
// the pause never came: the family kept tapping the X, and a closed turn
// reported nothing.
//
// Wakes by a taught voice (public/kiosk-wake/voices.js) are held to less:
// three that come to nothing and only the taught voices stop waking it, for
// an hour. The name itself is still heard, as it is with nobody taught.
//
// KioskWake reports each wake (`wakeHeard`), KioskVoice reports how its turn
// went (`wakeTurnWas`), and KioskWake asks after a false one. All of it is
// kept in localStorage (times and fixed words only), so a reload neither ends
// a pause nor forgets the wakes that led to it.

type Outcome = "pending" | "false" | "real";
type Wake = { at: number; outcome: Outcome; voice: boolean };
type Kept = { wakes: Wake[]; pausedUntil: number; voicesOffUntil: number };

const KEY = "homehub.kiosk.wakeBurst";
const KEEP_MS = 60 * 60_000;
const KEEP_MAX = 100;
/** No pause is longer, so a kept time further off than this is a wrong clock, not a pause. */
const LONGEST_PAUSE_MS = 60 * 60_000;

/** Every wake, real or not, within the window that pauses it anyway: no family wakes it this often. */
export const ANY_WAKE_BURST = 20;
/** This many false wakes by taught voices within the window, and those stop waking it for a while. */
export const VOICE_WAKE_BURST = 3;
export const VOICE_WAKES_OFF_MS = 60 * 60_000;

/** A pause's end, if it's still ahead and no further off than any pause it gives; else 0. */
const stillPaused = (until: number, now: number) => (until > now && until <= now + LONGEST_PAUSE_MS ? until : 0);
/** Within the last `ms`. A time ahead of the clock (it was set back) isn't. */
const within = (at: number, ms: number, now: number) => at <= now && now - at < ms;

let kept: Kept | null = null;
const falseWakeListeners = new Set<() => void>();

/** What an earlier page left, with every time checked against the clock now (it may be old, edited or from a wrong clock). */
function read(now: number): Kept {
  const none: Kept = { wakes: [], pausedUntil: 0, voicesOffUntil: 0 };
  try {
    const saved = JSON.parse(globalThis.localStorage?.getItem(KEY) ?? "null") as Partial<Record<keyof Kept, unknown>> | null;
    if (!saved || typeof saved !== "object") return none;
    const until = (value: unknown) => (typeof value === "number" ? stillPaused(value, now) : 0);
    const wakes = (Array.isArray(saved.wakes) ? saved.wakes : []).flatMap((item: unknown): Wake[] => {
      const { at, outcome, voice } = (item ?? {}) as Partial<Record<keyof Wake, unknown>>;
      if (typeof at !== "number" || !within(at, KEEP_MS, now)) return [];
      if (outcome !== "pending" && outcome !== "false" && outcome !== "real") return [];
      return [{ at, outcome, voice: voice === true }];
    });
    return { wakes: wakes.slice(-KEEP_MAX), pausedUntil: until(saved.pausedUntil), voicesOffUntil: until(saved.voicesOffUntil) };
  } catch {
    return none; // Blocked, or not ours.
  }
}

function state(now: number): Kept {
  return (kept ??= read(now));
}

function save(): void {
  try { globalThis.localStorage?.setItem(KEY, JSON.stringify(kept)); } catch { /* blocked: this page only */ }
}

/** Called after each false wake is reported (KioskWake checks the pause then). */
export function onFalseWake(listener: () => void): () => void {
  falseWakeListeners.add(listener);
  return () => { falseWakeListeners.delete(listener); };
}

/** The name was heard; `voice`: only by a taught voice, not the keyword listener. */
export function wakeHeard(now = Date.now(), voice = false): void {
  const all = state(now);
  all.wakes = [...all.wakes.filter(wake => within(wake.at, KEEP_MS, now)), { at: now, outcome: "pending" as const, voice }].slice(-KEEP_MAX);
  save();
}

/**
 * How the turn after the latest wake went. "false": nobody spoke, what
 * followed wasn't words or was only a closing word (transcription makes
 * "Thank you." of noise), nothing understood it (unclear, not for me), or
 * someone closed Talk before it did anything. "real": it was understood,
 * answered or acted on. Returns true when it was the latest wake's first report.
 */
export function wakeTurnWas(outcome: "false" | "real"): boolean {
  const latest = kept?.wakes.at(-1);
  if (!latest || latest.outcome !== "pending") return false;
  latest.outcome = outcome;
  save();
  if (outcome === "false") falseWakeListeners.forEach(listener => listener());
  return true;
}

/**
 * Enough false wakes in the window (or ANY_WAKE_BURST wakes of any kind)
 * that listening should pause.
 */
export function wakePauseDue(limit: number, windowMs: number, now = Date.now()): boolean {
  const all = state(now);
  const recent = all.wakes.filter(wake => within(wake.at, windowMs, now));
  if (recent.filter(wake => wake.outcome === "false").length < limit && recent.length < ANY_WAKE_BURST) return false;
  all.wakes = [];
  save();
  return true;
}

/** Enough false wakes by taught voices in the window that those should stop waking it. */
export function voicesOffDue(windowMs: number, now = Date.now()): boolean {
  return state(now).wakes.filter(wake => wake.voice && wake.outcome === "false" && within(wake.at, windowMs, now)).length >= VOICE_WAKE_BURST;
}

/** Remember a pause across reloads: all listening, or only the taught voices. */
export function keepWakePause(what: "all" | "voices", until: number, now = Date.now()): void {
  const all = state(now);
  if (what === "all") all.pausedUntil = until;
  else all.voicesOffUntil = until;
  save();
}

/** When a pause ends (ms), or 0 when there's none now. Checked against the clock each time, which may have been set since. */
export function wakePausedUntil(what: "all" | "voices", now = Date.now()): number {
  const all = state(now);
  return stillPaused(what === "all" ? all.pausedUntil : all.voicesOffUntil, now);
}

/**
 * How long until a pause the page holds should be lifted: null when it holds
 * none (0). One that ended before anyone started waiting for it (kept over a
 * reload, over a moment later) is 0, not null: it still has to be lifted.
 */
export function pauseLeftMs(until: number, now = Date.now()): number | null {
  return until === 0 ? null : Math.max(0, until - now);
}

/** Tests only: forget everything, or (`reload`) only what this page holds, as a page load does. */
export function resetWakeBurst(how: "all" | "reload" = "all"): void {
  kept = null;
  if (how === "all") { try { globalThis.localStorage?.removeItem(KEY); } catch { /* blocked */ } }
}
