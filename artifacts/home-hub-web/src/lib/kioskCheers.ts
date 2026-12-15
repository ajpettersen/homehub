// Homie cheers at the wall screen (owner's ask, 2026-12-15): when a routine
// finishes or a chore is checked off there, one short fixed line, first names
// only ("Nice job, Holden! Ten stars."). Several in a few seconds become one
// line. Never 10 PM–6 AM, never over other speech, a ringing timer or Talk,
// at most one a minute and 30 a day per screen, and only when the screen's
// sound works. The server speaks it without moderation only in these exact
// shapes and only with the household's children's names
// (api-server lib/voiceCheers.ts; keep CHEER_OPENERS and NUMBER_WORDS equal,
// test:voice-cheers checks); anything else would be moderated.

export const CHEER_OPENERS = ["Nice job", "Great work", "Way to go", "Well done", "Awesome job", "High five"] as const;

const NUMBER_WORDS = [
  "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten",
  "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty",
] as const;
const TENS = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"] as const;

/** Wait this long after the first cheer for more, then say them as one line. */
export const CHEER_BATCH_MS = 2_500;
/** At most one cheer a minute… */
export const CHEER_GAP_MS = 60_000;
/** …and this many a day per screen. */
export const CHEERS_A_DAY = 30;
/** A cheer that can't be said within this long (speech, a timer, Talk) is dropped, not saved for later. */
export const CHEER_WAIT_MS = 10_000;
/** The most names in one line; more is "everyone". */
const MAX_NAMES = 4;

export interface CheerEvent { name: string | null; stars: number }

function starsWord(n: number): string {
  if (n <= 20) return NUMBER_WORDS[n];
  if (n < 100) return n % 10 ? `${TENS[Math.floor(n / 10)]}-${NUMBER_WORDS[n % 10]}` : TENS[Math.floor(n / 10)];
  return String(n);
}

function capital(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** A first name the server will accept: the first word, plain letters, apostrophes and hyphens only. */
export function cheerName(name: string | null | undefined): string | null {
  const first = (name ?? "").trim().split(/\s+/)[0] ?? "";
  return /^\p{L}[\p{L}'’-]{0,30}$/u.test(first) ? first : null;
}

/**
 * The line for a batch of cheers. `pick` chooses the opener (0 ≤ pick < 1),
 * so lines rotate. Names in the order they came, once each; no usable name,
 * or more than MAX_NAMES, is "everyone".
 */
export function cheerLine(events: CheerEvent[], pick: number): string | null {
  if (!events.length) return null;
  const names: string[] = [];
  let unnamed = false;
  for (const event of events) {
    const name = cheerName(event.name);
    if (!name) unnamed = true;
    else if (!names.includes(name)) names.push(name);
  }
  const who = unnamed || names.length === 0 || names.length > MAX_NAMES
    ? "everyone"
    : names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  const opener = CHEER_OPENERS[Math.min(CHEER_OPENERS.length - 1, Math.floor(Math.max(0, pick) * CHEER_OPENERS.length))];
  const stars = events.reduce((sum, event) => sum + Math.max(0, Math.floor(event.stars || 0)), 0);
  const tail = stars === 1 ? " One star." : stars > 1 ? ` ${capital(starsWord(stars))} stars.` : "";
  return `${opener}, ${who}!${tail}`;
}

/** What the screen remembers (localStorage), per local day. */
export interface CheerLog { day: string; count: number; lastAt: number }

/** Whether a cheer may be said now, by the screen's own rules (sound, quiet hours and the rest are the caller's). */
export function cheerAllowed(log: CheerLog | null, today: string, now: number): boolean {
  if (!log || log.day !== today) return true;
  return log.count < CHEERS_A_DAY && now - log.lastAt >= CHEER_GAP_MS;
}

export function cheerSaid(log: CheerLog | null, today: string, now: number): CheerLog {
  return { day: today, count: (log && log.day === today ? log.count : 0) + 1, lastAt: now };
}

export function readCheerLog(raw: string | null): CheerLog | null {
  try {
    const value = JSON.parse(raw ?? "null");
    return value && typeof value.day === "string" && Number.isFinite(value.count) && Number.isFinite(value.lastAt) ? value : null;
  } catch {
    return null;
  }
}

// ── the bus: chores and routines say "cheer", the wall screen decides when ──

type Listener = (event: CheerEvent) => void;
const listeners = new Set<Listener>();

export function cheer(event: CheerEvent): void {
  for (const listener of listeners) listener(event);
}

export function onCheer(listener: Listener): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
