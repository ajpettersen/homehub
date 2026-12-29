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
import { SAME_GAME_MS, USUAL_LEAD_MS, householdTeam, minuteOfDay, teamShorts, type GameSport, type GameToday, type SuppliedGame } from "./gameChant";
import { dateInMaintenanceTimeZone } from "./maintenanceDates";
import { LINKISH, listenedForWord, plainText, tidyText } from "./showWords";
import { isOwnLine } from "./voiceOwnLines";

export type { GameShowLine };
export { listenedForWord };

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
/** The screen gets a show's lines this long before its button opens: room for its once-a-minute read. */
const SEND_AHEAD_MS = 2 * 60_000;
/** So, for a game with the usual fifteen minutes, this long before the start. */
export const SHOW_SEND_MS = USUAL_LEAD_MS + SEND_AHEAD_MS;
/** The announcers' pace, for the length shown to whoever writes one (about 15 characters a second). */
const CHARS_PER_SECOND = 15;

const SPORTS: readonly GameSport[] = ["basketball", "football", "hockey", "baseball", "soccer", "other"];

export interface GameShowInput {
  team: string; sport: GameSport;
  /** The real start of the game. */
  startsAt: string;
  /** When the button and pop-up open, if the writer chose; null lets HomeHub decide (lib/gameChant.ts earlyShowAt). */
  showAt: string | null;
  lines: GameShowLine[];
}
export interface GameShow extends GameShowInput { id: string; updatedAt: string }

/** One line's words, tidied, or why it can't be said. */
export function checkShowText(value: unknown): { ok: true; text: string } | { ok: false; why: string } {
  const no = (why: string) => ({ ok: false as const, why });
  if (typeof value !== "string") return no("needs text");
  // An invisible U+FEFF counts as a space to \s, so it's looked for before spaces are tidied.
  if (value.includes("\uFEFF")) return no("has an invisible character in it. Type it again as plain words");
  // NFKC joins an accent to its letter, so "José" passes however it was typed.
  const text = tidyText(value);
  if (!text) return no("is empty");
  if (text.length > SHOW_LINE_CHARS) return no(`is ${text.length} characters; ${SHOW_LINE_CHARS} is the most. Split it into two lines`);
  if (!plainText(text)) return no("must be plain words: ordinary and accented letters, numbers and everyday punctuation (no links, emoji, markup, invisible characters or look-alike letters)");
  if (LINKISH.test(text)) return no("looks like it has a link in it, or no space after a full stop");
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

const ISO_WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;
function isoTime(value: unknown): number {
  return typeof value === "string" && ISO_WITH_ZONE.test(value) ? Date.parse(value) : Number.NaN;
}

/**
 * A PUT's body, checked against the household's Sports teams. Errors say which line and what to change.
 * `timeZone` is the household's, or null when HomeHub doesn't know it: showAt's day and hours then aren't
 * checked here (the screen never opens a show on another day or in quiet hours anyway).
 */
export function parseGameShow(body: unknown, teams: Array<{ league: string; name: string; id?: string }>, now: Date, timeZone: string | null = null): { ok: true; value: GameShowInput } | { ok: false; error: string } {
  const no = (error: string) => ({ ok: false as const, error });
  if (!body || typeof body !== "object" || Array.isArray(body)) return no("Send { team, startsAt, lines }.");
  const { team: name, sport: wanted, startsAt, showAt, lines } = body as Record<string, unknown>;

  const team = typeof name === "string" && name.length <= 80 ? householdTeam(teams, name) : null;
  if (!team) return no(`team must be one of the household's Sports teams (Settings → Wall screen → Verse of the day → Teams): ${teamShorts(teams).join(", ") || "none are set"}.`);
  let sport: GameSport;
  if (wanted !== undefined) {
    if (!SPORTS.includes(wanted as GameSport) || !(team.sports.includes(wanted as GameSport) || team.sports.length === 0)) return no(`sport must be what the ${team.short} play: ${(team.sports.length ? team.sports : SPORTS).join(" or ")}.`);
    sport = wanted as GameSport;
  } else if (team.sports.length > 1) return no(`The ${team.short} play more than one sport: add sport (${team.sports.join(" or ")}).`);
  else sport = team.sports[0] ?? "other";

  const at = isoTime(startsAt);
  if (!Number.isFinite(at)) return no("startsAt must be the game's start with its zone, like 2027-01-02T19:15:00-06:00.");
  if (at <= now.getTime()) return no("startsAt has passed: a show is for a game still ahead.");
  if (at > now.getTime() + SHOW_AHEAD_DAYS * 86_400_000) return no(`startsAt can be up to ${SHOW_AHEAD_DAYS} days ahead, so the facts are still current when it plays.`);

  // Left out or null: HomeHub decides. One that has passed is fine: the show may be sent again while it's on offer.
  let opens: number | null = null;
  if (showAt !== undefined && showAt !== null) {
    opens = isoTime(showAt);
    if (!Number.isFinite(opens)) return no("showAt must be a time with its zone, like 2027-01-02T18:45:00-06:00, or left out.");
    if (opens > at) return no("showAt is when the show opens, so it can't be after startsAt, the real start of the game.");
    if (timeZone) {
      if (dateInMaintenanceTimeZone(timeZone, new Date(opens)) !== dateInMaintenanceTimeZone(timeZone, new Date(at))) return no("showAt must be on the day of the game, on the household's clock.");
      const minute = minuteOfDay(timeZone, opens);
      if (minute >= 22 * 60 || minute < 6 * 60) return no("showAt can't be between 10 PM and 6 AM on the household's clock: the wall screen is quiet then.");
    } else if (at - opens >= 86_400_000) return no("showAt must be on the day of the game.");
  }

  const checked = checkShowLines(lines);
  if (!checked.ok) return checked;
  return { ok: true, value: { team: team.short, sport, startsAt: new Date(at).toISOString(), showAt: opens === null ? null : new Date(opens).toISOString(), lines: checked.lines } };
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
  return a.team === b.team && a.sport === b.sport && a.startsAt === b.startsAt && a.showAt === b.showAt
    && a.lines.length === b.lines.length && a.lines.every((line, i) => line.role === b.lines[i].role && line.text === b.lines[i].text);
}

/** One game: the same team within two hours of the real start (never the show's time), the rule the calendars' copies are merged by. */
export function isSameGame(a: { team: string; startsAt: string }, b: { team: string; startsAt: string }): boolean {
  return a.team === b.team && Math.abs(Date.parse(a.startsAt) - Date.parse(b.startsAt)) < SAME_GAME_MS;
}

/**
 * summary.game with its show's lines, once its button is about to open: nothing about a show leaves the server earlier, and only the lines do
 * (no id, no dates). Stored lines are checked again; a show that no longer
 * passes is left out whole, and the game keeps its usual script.
 */
export function gameWithShow(game: GameToday | null, shows: ReadonlyArray<SuppliedGame & { lines: unknown }>, now: Date): (GameToday & { show?: GameShowLine[] }) | null {
  if (!game) return game;
  const opens = game.showAt ? Date.parse(game.showAt) : Date.parse(game.startsAt) - USUAL_LEAD_MS;
  if (opens - now.getTime() > SEND_AHEAD_MS) return game;
  const show = shows.find(entry => isSameGame(entry, { team: game.teamShort, startsAt: game.startsAt }));
  const checked = show ? checkShowLines(show.lines) : null;
  return checked?.ok ? { ...game, show: checked.lines } : game;
}
