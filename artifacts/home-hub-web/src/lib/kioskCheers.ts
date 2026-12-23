// Homie cheers at the wall screen (owner's ask, 2026-12-15): when a routine
// finishes or a chore is checked off there, one short fixed line, first names
// only ("Nice job, Holden! Ten stars."). Several in a few seconds become one
// line. Never 10 PM–6 AM, never over other speech, a ringing timer or Talk,
// at most one a minute and 30 a day per screen, and only when the screen's
// sound works. The server speaks it without moderation only in these exact
// shapes and only with the household's children's names
// (api-server lib/voiceCheers.ts; keep CHEER_OPENERS, HYPE_CHEER_SETS and
// NUMBER_WORDS equal, test:voice-cheers checks); anything else would be moderated.
//
// In Homie's "Hype announcer" style (Settings → Voice, AJ 2026-12-23) the
// lines come from the hype sets instead, ending "!" ("Skol! Touchdown,
// Holden! Ten stars!"). Which sets is the server's seasonal rule (a holiday,
// else the household's teams' sports in season, else general; api-server
// lib/voiceCheerSeason.ts); the screen gets only their ids and takes turns
// between them (lib/kioskSpeechStyle.ts). Original lines only: no real
// person's catchphrases or names.

export const CHEER_OPENERS = ["Nice job", "Great work", "Way to go", "Well done", "Awesome job", "High five"] as const;

/** Hype cheers' openers, by set: the same as the server's, word for word and in order. */
export const HYPE_CHEER_SETS = {
  "general": ["What a play", "Huge play", "Unstoppable", "Now that's a highlight", "Crowd goes wild", "Clutch move"],
  "football": ["Touchdown", "What a catch", "Into the end zone", "What a run", "First down", "Huge gain"],
  "football-skol": ["Skol! Touchdown", "Skol! What a catch", "Skol! Into the end zone", "Touchdown", "What a run", "First down"],
  "hockey": ["Goal", "Top shelf", "What a goal", "Light the lamp", "Hat trick", "Off the post and in"],
  "baseball": ["Home run", "Out of the park", "Grand slam", "What a swing", "Over the fence", "Safe at home"],
  "basketball": ["Swish", "Nothing but net", "Buzzer beater", "Slam dunk", "Off the glass", "And one"],
  "new-year": ["Happy New Year", "Fresh-start effort", "Countdown complete", "Cheers to that", "New year, new record"],
  "valentines": ["Love that effort", "Sweetheart move", "Cupid approved", "Heart-eyes work"],
  "st-patricks": ["Pot-of-gold work", "Green machine", "Shamrock-solid", "Four-leaf effort"],
  "easter": ["Egg-cellent", "Egg-straordinary", "Bunny-approved", "Basket-worthy work"],
  "fourth-of-july": ["Fireworks", "Star-spangled effort", "Red, white and wow", "Firecracker work", "Sparkler-bright"],
  "halloween": ["Spook-tacular", "Fang-tastic", "Treat earned", "Wicked good work", "Howl-worthy", "Spooky good"],
  "thanksgiving": ["Gobble gobble", "Pie-worthy work", "Thankful for you", "Turkey-day touchdown", "Extra pie for that"],
  "christmas": ["Ho ho ho", "Sleigh it", "Top of the nice list", "Elf-level effort", "North Pole approved", "Jolly good work"],
} as const satisfies Record<string, readonly string[]>;
export type HypeCheerSet = keyof typeof HYPE_CHEER_SETS;

export function isHypeCheerSet(value: unknown): value is HypeCheerSet {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(HYPE_CHEER_SETS, value);
}

/** Which openers a cheer uses and how it ends: calm "." (as before), hype "!". */
export interface CheerWords { openers: readonly string[]; end: "." | "!" }
export const CALM_CHEER_WORDS: CheerWords = { openers: CHEER_OPENERS, end: "." };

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
 * or more than MAX_NAMES, is "everyone". `words`: calm unless given.
 */
export function cheerLine(events: CheerEvent[], pick: number, words: CheerWords = CALM_CHEER_WORDS): string | null {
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
  const openers = words.openers.length ? words.openers : CHEER_OPENERS;
  const end = words.openers.length ? words.end : ".";
  const opener = openers[Math.min(openers.length - 1, Math.floor(Math.max(0, pick) * openers.length))];
  const stars = events.reduce((sum, event) => sum + Math.max(0, Math.floor(event.stars || 0)), 0);
  const tail = stars === 1 ? ` One star${end}` : stars > 1 ? ` ${capital(starsWord(stars))} stars${end}` : "";
  return `${opener}, ${who}!${tail}`;
}

/**
 * The words and opener pick for a screen's `turn`-th cheer of the day. Calm:
 * the calm openers in turn, as before. Hype: the sets take turns (a holiday's
 * set alone, or each sport in season), then each set's openers in turn;
 * unknown ids are skipped, and none left means the general set.
 */
export function cheerTurn(style: string, sets: readonly string[], turn: number): { words: CheerWords; pick: number } {
  const n = Math.max(0, Math.floor(turn) || 0);
  if (style !== "hype") return { words: CALM_CHEER_WORDS, pick: ((n % CHEER_OPENERS.length) + 0.5) / CHEER_OPENERS.length };
  const known = sets.filter(isHypeCheerSet);
  const list = known.length ? known : (["general"] as const);
  const openers = HYPE_CHEER_SETS[list[n % list.length]];
  const round = Math.floor(n / list.length);
  return { words: { openers, end: "!" }, pick: ((round % openers.length) + 0.5) / openers.length };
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
