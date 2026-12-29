/**
 * The rules for keeping the cartoon shows (lib/savedShows.ts): what the
 * wall screen may say about one that played, how a line's sound is made
 * small, and how long things stay. Pure, no database.
 *
 * The screen has no sign-in, so it is never believed about content. It names
 * lines by ids this server made (showLineId), a cue or a team from a fixed
 * list, and a few numbers; every word and every sound in a saved show is the
 * server's own.
 */
import { createHash, createHmac, randomBytes } from "node:crypto";

export const SHOW_KEEP_DAYS = 14;
export const SHOWS_MAX = 30;
/** New pregame shows saved per household and day, deleted ones included: a paired screen's made-up requests can't crowd out the real ones. */
export const GAME_SHOWS_PER_DAY = 3;
/** A saved show's sound, together: about 5½ minutes. Lines past it are kept as captions. */
export const SHOW_AUDIO_MAX = 4 * 1024 * 1024;
/** One line's sound: about 20 seconds. Longer is kept as words only. */
export const LINE_SAMPLES_MAX = 24_000 * 20;
/** A line no show has used yet waits this long for its show to end. */
export const LINE_WAIT_MS = 24 * 60 * 60_000;
/** A fixed line the tablet keeps for 60 days (home-hub-web lib/kioskLineStore.ts): a little longer than the tablet does. */
export const FIXED_LINE_KEEP_MS = 62 * 24 * 60 * 60_000;
/** Lines kept that no saved show uses, per household; the ones ending soonest go first. */
export const SPARE_LINES_MAX = 500;
export const SHARE_DAYS = 7;

const DAY_MS = 86_400_000;
const SHOW_MS_MAX = 10 * 60_000;
/** A show opens on the day of its game, never before 6 AM (lib/gameShowRules.ts parseGameShow). */
const EARLIEST_SHOW_MS = 18 * 60 * 60_000;
const LINES_MAX = 80;

// ── Names for lines ─────────────────────────────────────────────────────────

/** What the screen calls a line: the same words in the same voice for the same household, and nothing anyone could work out. */
export function showLineId(secret: string, householdId: number, sound: string, text: string): string {
  return createHmac("sha256", secret).update(`homehub-show-line:v1:${householdId}:${sound}:${text}`).digest("hex").slice(0, 32);
}
const LINE_ID = /^[0-9a-f]{32}$/;

// ── What the screen says about a show ───────────────────────────────────────

export const SHOW_SPEAKERS = ["host", "cohost", "rookie", "all"] as const;
export type ShowSpeaker = (typeof SHOW_SPEAKERS)[number];
/** The stage's sounds (home-hub-web lib/kioskGameSounds.ts), plus the handclaps and the quiet crowd. */
export const SHOW_CUES = [
  "basketball-open", "basketball-sting", "basketball-close", "viking-open", "viking-skol-beat", "viking-close", "news-open", "news-close", "claps", "crowd-bed",
] as const;

export interface PlayedLine { ids: string[]; who: ShowSpeaker; lineup?: true; at: number; ms: number }
export interface PlayedShow {
  kind: "news" | "game";
  /** A game's team, by its short name: checked against the household's own teams, never kept as sent. */
  team: string | null;
  startsAt: Date | null;
  ms: number;
  lines: PlayedLine[];
  cues: Array<{ name: string; at: number; ms: number }>;
  jumps: number[];
}

const whole = (value: unknown, max: number): number | null => (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= max ? value : null);

/** A show the screen says it played, or null when any of it isn't exactly the expected shape. */
export function parsePlayedShow(body: unknown, now: number): PlayedShow | null {
  const raw = body as Record<string, unknown> | null;
  if (!raw || typeof raw !== "object" || (raw.kind !== "news" && raw.kind !== "game")) return null;
  const ms = whole(raw.ms, SHOW_MS_MAX);
  if (ms === null || ms < 5_000 || !Array.isArray(raw.lines) || !Array.isArray(raw.cues) || !Array.isArray(raw.jumps)) return null;
  if (raw.lines.length < 2 || raw.lines.length > LINES_MAX || raw.cues.length > 30 || raw.jumps.length > 30) return null;
  let team: string | null = null;
  let startsAt: Date | null = null;
  if (raw.kind === "game") {
    if (typeof raw.team !== "string" || raw.team.length > 40 || typeof raw.startsAt !== "string" || raw.startsAt.length > 40) return null;
    const at = Date.parse(raw.startsAt);
    // The show plays in the quarter hour before the start, or earlier the same day for a late game
    // (lib/gameChant.ts earlyShowAt), and is told about right after.
    if (!Number.isFinite(at) || at < now - 60 * 60_000 || at > now + EARLIEST_SHOW_MS) return null;
    team = raw.team;
    startsAt = new Date(at);
  }
  const lines: PlayedLine[] = [];
  let last = 0;
  for (const entry of raw.lines as Array<Record<string, unknown> | null>) {
    const at = whole(entry?.at, ms);
    const length = whole(entry?.ms, 60_000);
    if (!entry || at === null || length === null || at < last || !(SHOW_SPEAKERS as readonly unknown[]).includes(entry.who)) return null;
    if (!Array.isArray(entry.ids) || entry.ids.length < 1 || entry.ids.length > 3 || !entry.ids.every(id => typeof id === "string" && LINE_ID.test(id))) return null;
    last = at;
    lines.push({ ids: [...entry.ids as string[]], who: entry.who as ShowSpeaker, ...(entry.lineup === true ? { lineup: true as const } : {}), at, ms: length });
  }
  const cues: PlayedShow["cues"] = [];
  for (const entry of raw.cues as Array<Record<string, unknown> | null>) {
    const at = whole(entry?.at, ms);
    const length = whole(entry?.ms, SHOW_MS_MAX);
    if (!entry || at === null || length === null || !(SHOW_CUES as readonly unknown[]).includes(entry.name)) return null;
    cues.push({ name: entry.name as string, at, ms: length });
  }
  const jumps = (raw.jumps as unknown[]).map(at => whole(at, ms));
  if (jumps.some(at => at === null)) return null;
  return { kind: raw.kind, team, startsAt, ms, lines, cues, jumps: jumps as number[] };
}

// ── Sound, made small ───────────────────────────────────────────────────────
// IMA ADPCM: 4 bits a sample instead of 16, a few lines of integer sums on
// both sides, no library. One line is one run from zero, low nibble first.
// The other half is home-hub-web lib/showReplay.ts.

const STEPS = [
  7, 8, 9, 10, 11, 12, 13, 14, 16, 17, 19, 21, 23, 25, 28, 31, 34, 37, 41, 45, 50, 55, 60, 66, 73, 80, 88, 97, 107, 118, 130, 143, 157, 173, 190, 209, 230, 253, 279, 307, 337, 371, 408, 449,
  494, 544, 598, 658, 724, 796, 876, 963, 1060, 1166, 1282, 1411, 1552, 1707, 1878, 2066, 2272, 2499, 2749, 3024, 3327, 3660, 4026, 4428, 4871, 5358, 5894, 6484, 7132, 7845, 8630, 9493, 10442, 11487,
  12635, 13899, 15289, 16818, 18500, 20350, 22385, 24623, 27086, 29794, 32767,
];
const INDEX = [-1, -1, -1, -1, 2, 4, 6, 8];

export function encodeAdpcm(pcm: Buffer): { audio: Buffer; samples: number } {
  const samples = Math.floor(pcm.length / 2);
  const audio = Buffer.alloc(Math.ceil(samples / 2));
  let predicted = 0;
  let index = 0;
  for (let i = 0; i < samples; i++) {
    let step = STEPS[index];
    let diff = pcm.readInt16LE(i * 2) - predicted;
    let code = 0;
    if (diff < 0) { code = 8; diff = -diff; }
    let moved = step >> 3;
    for (let bit = 4; bit > 0; bit >>= 1) {
      if (diff >= step) { code |= bit; diff -= step; moved += step; }
      step >>= 1;
    }
    predicted = Math.max(-32768, Math.min(32767, code & 8 ? predicted - moved : predicted + moved));
    index = Math.max(0, Math.min(88, index + INDEX[code & 7]));
    audio[i >> 1] |= i % 2 ? code << 4 : code;
  }
  return { audio, samples };
}

/** Below this (about -40 dBFS) is quiet; a little is left at each end. As the screen's own player does (lib/kioskAudio.ts). */
const QUIET = 328;
const LEAVE = 24_000 * 0.05;

/** The line without the quiet at its ends, which the screen skipped too. */
export function trimQuiet(pcm: Buffer): Buffer {
  const samples = Math.floor(pcm.length / 2);
  let first = 0;
  while (first < samples && Math.abs(pcm.readInt16LE(first * 2)) <= QUIET) first++;
  if (first === samples) return pcm.subarray(0, 0);
  let last = samples - 1;
  while (Math.abs(pcm.readInt16LE(last * 2)) <= QUIET) last--;
  return pcm.subarray(Math.max(0, first - LEAVE) * 2, Math.min(samples, last + 1 + LEAVE) * 2);
}

// ── Sharing ─────────────────────────────────────────────────────────────────

/** 256 random bits: nobody guesses one. */
export function newShareToken(): string {
  return randomBytes(32).toString("base64url");
}
export function shareTokenHash(token: unknown): string | null {
  return typeof token === "string" && /^[A-Za-z0-9_-]{43}$/.test(token) ? createHash("sha256").update(`homehub-show-share:${token}`).digest("hex") : null;
}
/** A week, or until the show itself goes, whichever is first. */
export function shareUntil(showCreatedAt: Date, now: Date): Date {
  return new Date(Math.min(now.getTime() + SHARE_DAYS * DAY_MS, showCreatedAt.getTime() + SHOW_KEEP_DAYS * DAY_MS));
}
export const keptSince = (now: Date) => new Date(now.getTime() - SHOW_KEEP_DAYS * DAY_MS);

/** At most `max` in any `windowMs`, in memory. `key` keeps separate counts; the map never grows past `keys`. */
export function createLimit(max: number, windowMs: number, keys = 5_000): (key?: string, now?: number) => boolean {
  const taken = new Map<string, number[]>();
  return (key = "", now = Date.now()) => {
    const recent = (taken.get(key) ?? []).filter(at => now - at < windowMs);
    if (recent.length >= max) { taken.set(key, recent); return false; }
    taken.delete(key);
    taken.set(key, [...recent, now]);
    if (taken.size > keys) taken.delete(taken.keys().next().value!);
    return true;
  };
}
