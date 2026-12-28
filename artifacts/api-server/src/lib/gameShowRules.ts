/**
 * What a supplied pregame show may hold, and when the wall screen gets it
 * (lib/gameShows.ts, routes/gameShows.ts; AJ, 2026-12-26). The "Hype us up!"
 * button then plays the family's starting lineup, these lines as two
 * announcers and a made-up rookie player they may interview, each with their
 * own voice, and the closing.
 *
 * The words come from outside (the owner's assistant or a parent), so they are
 * only ever text to read aloud: plain words, short, few, checked here when
 * saved and again when read back, and each one moderated when the server speaks it
 * (routes/kioskSpeech.ts, `role`), whatever was checked before.
 *
 * Pure: no database, no fetching, so tests run it as is.
 */
import type { GameShowLine } from "@workspace/db";
import { SAME_GAME_MS, householdTeam, teamShorts, type GameSport, type GameToday, type SuppliedGame } from "./gameChant";
import { isOwnLine } from "./voiceOwnLines";

export type { GameShowLine };

export const SHOW_ROLES = ["host", "cohost", "rookie"] as const;

function isShowRole(value: unknown): value is GameShowLine["role"] {
  return typeof value === "string" && (SHOW_ROLES as readonly string[]).includes(value);
}
export const SHOW_LINES_MIN = 2;
/**
 * One speech call a line, so this and the lineup's few parts fit the hype's
 * caps (lib/voiceLimits.ts): test:game-shows does the sum.
 */
export const SHOW_LINES_MAX = 24;
/** About as long as the usual scripts' longest part (12 seconds): one speech call has ten seconds to make it. */
export const SHOW_LINE_CHARS = 180;
/** All lines together: two and a half minutes or more, plus the lineup and the closing chant; how long depends on the voices' pace. */
export const SHOW_TOTAL_CHARS = 2_200;
/** How far ahead a show may be written: facts go stale. */
export const SHOW_AHEAD_DAYS = 14;
/** The screen gets a show from this long before the start: the button's fifteen minutes, and room for its once-a-minute read. */
export const SHOW_SEND_MS = 17 * 60_000;
/** The announcers' pace, for the length shown to whoever writes one (about 15 characters a second). */
const CHARS_PER_SECOND = 15;

const SPORTS: readonly GameSport[] = ["basketball", "football", "hockey", "baseball", "soccer", "other"];

export interface GameShowInput { team: string; sport: GameSport; startsAt: string; lines: GameShowLine[] }
export interface GameShow extends GameShowInput { id: string; updatedAt: string }

/**
 * Words the wake listener acts on or could take for them. It hears the room
 * while the show plays, and "stop" (or "turn it off") ends it; Homie's name
 * opens Talk. The hype's own scripts keep to the same list
 * (home-hub-web test/kiosk-game-hype.test.mjs).
 */
const LISTENED_FOR = /(?<![\p{L}\p{N}])(?:[\p{L}\p{N}]*stop(?!her)\p{L}*|spot\p{L}*|tops?|drop\p{L}*|shop\p{L}*|stomp\p{L}*|turn\p{L}*|home(?!r)\p{L}*|hom(?:ie|ies|ey|y))(?![\p{L}\p{N}])/iu;

/**
 * Letters a line may have: A to Z, those with accents (é, ñ, ū: A to Z once the marks are off), and the few
 * others ordinary names use. Not all of Latin Extended: it holds letters that only look like another (ı, ĸ, ƙ, Ɩ, ƨ,
 * ǃ), which would hide a word from moderation and from listenedForWord.
 */
const OTHER_LETTERS = "ßæœøłđðþÆŒØŁĐÐÞ";
function plainLetter(char: string): boolean {
  if (/[A-Za-z]/.test(char)) return true;
  return /[\u00C0-\u024F]/.test(char) && (OTHER_LETTERS.includes(char) || /^[A-Za-z]\p{M}+$/u.test(char.normalize("NFD")));
}
/** Every character is a plain letter, a digit, a space or everyday punctuation: no loose accents, nothing invisible. */
function plainText(text: string): boolean {
  return [...text].every(char => /[0-9 .,'"!?&()%$+:;–—-]/.test(char) || plainLetter(char));
}
const UNMARKED: Readonly<Record<string, string>> = { ø: "o", ł: "l", đ: "d", ð: "d" };

/** The first word of `text` the wake listener could act on, or null. Accents don't hide one. */
export function listenedForWord(text: string): string | null {
  return LISTENED_FOR.exec(text.normalize("NFKD").replace(/\p{M}+/gu, "").replace(/[øłđð]/giu, char => UNMARKED[char.toLowerCase()]))?.[0] ?? null;
}

/** One line's words, tidied, or why it can't be said. */
export function checkShowText(value: unknown): { ok: true; text: string } | { ok: false; why: string } {
  const no = (why: string) => ({ ok: false as const, why });
  if (typeof value !== "string") return no("needs text");
  // An invisible U+FEFF counts as a space to \s, so it's looked for before spaces are tidied.
  if (value.includes("\uFEFF")) return no("has an invisible character in it. Type it again as plain words");
  // NFKC joins an accent to its letter, so "José" passes however it was typed.
  const text = value.normalize("NFKC").replace(/[‘’]/g, "'").replace(/[“”]/g, "\"").replace(/\s+/g, " ").trim();
  if (!text) return no("is empty");
  if (text.length > SHOW_LINE_CHARS) return no(`is ${text.length} characters; ${SHOW_LINE_CHARS} is the most. Split it into two lines`);
  if (!plainText(text)) return no("must be plain words: ordinary and accented letters, numbers and everyday punctuation (no links, emoji, markup, invisible characters or look-alike letters)");
  if (/www\.|[\p{L}\p{N}]\.[a-z]{2,}\b/iu.test(text)) return no("looks like it has a link in it, or no space after a full stop");
  if (!/\p{L}/u.test(text)) return no("needs words");
  if (!/[.!?]["')]*$/.test(text)) return no("must end with a full stop, ! or ?");
  const word = listenedForWord(text);
  if (word) {
    return no(`says "${word}". The wall screen listens for "stop", "turn it off" and Homie's name while the show plays, so a line can't have stop, spot, top, drop, shop, stomp, turn or home, nor longer words made from them (unstoppable, turnover, dropped, hometown). Say it another way: "hold back", "best", "fumble", "in Minneapolis"`);
  }
  if (isOwnLine(text)) return no("is exactly one of Homie's own fixed replies. Word it differently");
  return { ok: true, text };
}

/** The writer's own id for a game: letters, numbers, dots, dashes and underscores. */
export function cleanShowId(value: unknown): string | null {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(value) ? value : null;
}
export const SHOW_ID_RULE = "The id is yours to pick: 1 to 80 letters, numbers, dots, dashes or underscores, like game-2027-01-03. Leave names out of it: request logs keep the path.";

/** A PUT's body, checked against the household's Sports teams. Errors say which line and what to change. */
export function parseGameShow(body: unknown, teams: Array<{ league: string; name: string; id?: string }>, now: Date): { ok: true; value: GameShowInput } | { ok: false; error: string } {
  const no = (error: string) => ({ ok: false as const, error });
  if (!body || typeof body !== "object" || Array.isArray(body)) return no("Send { team, startsAt, lines }.");
  const { team: name, sport: wanted, startsAt, lines } = body as Record<string, unknown>;

  const team = typeof name === "string" && name.length <= 80 ? householdTeam(teams, name) : null;
  if (!team) return no(`team must be one of the household's Sports teams (Settings → Wall screen → Verse of the day → Teams): ${teamShorts(teams).join(", ") || "none are set"}.`);
  let sport: GameSport;
  if (wanted !== undefined) {
    if (!SPORTS.includes(wanted as GameSport) || !(team.sports.includes(wanted as GameSport) || team.sports.length === 0)) return no(`sport must be what the ${team.short} play: ${(team.sports.length ? team.sports : SPORTS).join(" or ")}.`);
    sport = wanted as GameSport;
  } else if (team.sports.length > 1) return no(`The ${team.short} play more than one sport: add sport (${team.sports.join(" or ")}).`);
  else sport = team.sports[0] ?? "other";

  const at = typeof startsAt === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/.test(startsAt) ? Date.parse(startsAt) : Number.NaN;
  if (!Number.isFinite(at)) return no("startsAt must be the game's start with its zone, like 2027-01-02T19:15:00-06:00.");
  if (at <= now.getTime()) return no("startsAt has passed: a show is for a game still ahead.");
  if (at > now.getTime() + SHOW_AHEAD_DAYS * 86_400_000) return no(`startsAt can be up to ${SHOW_AHEAD_DAYS} days ahead, so the facts are still current when it plays.`);

  const checked = checkShowLines(lines);
  if (!checked.ok) return checked;
  return { ok: true, value: { team: team.short, sport, startsAt: new Date(at).toISOString(), lines: checked.lines } };
}

export function checkShowLines(lines: unknown): { ok: true; lines: GameShowLine[] } | { ok: false; error: string } {
  if (!Array.isArray(lines) || lines.length < SHOW_LINES_MIN || lines.length > SHOW_LINES_MAX) {
    return { ok: false, error: `lines must be ${SHOW_LINES_MIN} to ${SHOW_LINES_MAX} of { role, text }, in the order they're said.` };
  }
  const out: GameShowLine[] = [];
  const problems: string[] = [];
  for (const [i, line] of lines.entries()) {
    const { role, text } = (line && typeof line === "object" ? line : {}) as { role?: unknown; text?: unknown };
    if (!isShowRole(role)) {
      problems.push(`Line ${i + 1}: role must be "host", "cohost" or "rookie".`);
      continue;
    }
    const checked = checkShowText(text);
    if (checked.ok) out.push({ role, text: checked.text });
    else problems.push(`Line ${i + 1} ${checked.why}.`);
  }
  // Every line's problem at once, so one fix-up is enough.
  if (problems.length) return { ok: false, error: problems.join(" ") };
  const total = showChars(out);
  if (total > SHOW_TOTAL_CHARS) return { ok: false, error: `The lines are ${total} characters together; ${SHOW_TOTAL_CHARS} is the most.` };
  return { ok: true, lines: out };
}

export function showChars(lines: readonly GameShowLine[]): number {
  return lines.reduce((sum, line) => sum + line.text.length, 0);
}

/** About how long the lines take to say. */
export function showSeconds(lines: readonly GameShowLine[]): number {
  return Math.round(showChars(lines) / CHARS_PER_SECOND);
}

/** Whether a PUT would change nothing. */
export function sameShow(a: GameShowInput, b: GameShowInput): boolean {
  return a.team === b.team && a.sport === b.sport && a.startsAt === b.startsAt
    && a.lines.length === b.lines.length && a.lines.every((line, i) => line.role === b.lines[i].role && line.text === b.lines[i].text);
}

/** One game: the same team within two hours, the rule the calendars' copies are merged by. */
export function isSameGame(a: { team: string; startsAt: string }, b: { team: string; startsAt: string }): boolean {
  return a.team === b.team && Math.abs(Date.parse(a.startsAt) - Date.parse(b.startsAt)) < SAME_GAME_MS;
}

/**
 * summary.game with its show's lines, once the game is close enough to be
 * hyped: nothing about a show leaves the server earlier, and only the lines do
 * (no id, no dates). Stored lines are checked again; a show that no longer
 * passes is left out whole, and the game keeps its usual script.
 */
export function gameWithShow(game: GameToday | null, shows: ReadonlyArray<SuppliedGame & { lines: unknown }>, now: Date): (GameToday & { show?: GameShowLine[] }) | null {
  if (!game || Date.parse(game.startsAt) - now.getTime() > SHOW_SEND_MS) return game;
  const show = shows.find(entry => isSameGame(entry, { team: game.teamShort, startsAt: game.startsAt }));
  const checked = show ? checkShowLines(show.lines) : null;
  return checked?.ok ? { ...game, show: checked.lines } : game;
}
