import type { ChantGame, ShowLine, ShowRole } from "./kioskGameChant.ts";
import { hypeStepMs, networkLine } from "./kioskGameHype.ts";
import { CHALLENGES, INTERVIEWS, JOKES, PREDICTIONS, TALES, TRIVIA } from "./kioskNewsBits.ts";
import { DAY_OFF_IDEAS, SCHOOL_AHEAD, SCHOOL_CHANGES_TOMORROW, SCHOOL_TOMORROW, breakLines } from "./kioskNewsDaysOff.ts";
import { OCCASIONS_MAX, TODAY_MAX, TOMORROW_MAX, joinWords, lineOk, type NewsEvent, type NewsFacts, type NewsItem, type Shout, type Sky } from "./kioskNewsFacts.ts";
import * as words from "./kioskNewsPhrases.ts";
import { saysName } from "./kioskWakeName.ts";
import { isMorningRoutine, routineMinutes } from "./routineWindow.ts";
import { isQuietHour, type HomePill, type PopupItem } from "./kioskPopups.ts";

// ── The family news (the owner, 2026-12-27: "Could we run with this news thing with cartoons?") ──
//
// Penny Playbook, Big Walt and Bo Biscuit read one show a day around breakfast:
// weather, school, the family's day, dinner, the teams, and a silly sign-off
// from Bo. About 2 minutes at most on a school day and 3 on a day off (the
// owner, 2026-12-28); a day with less news is just shorter, never filled up
// with jokes (BIT_CAPS) or made-up facts. What matters most comes first and
// goes last (RUNDOWN and Piece.need): school, weather, the kids' day, their
// results, shoutouts, reminders, dinner, sports, history, then the silly bits
// (kioskNewsBits.ts), of which only the day's one joke always stays. It plays
// only on a tap, and is over before the bus countdown. It is the pregame show's machinery
// with another script: the same cartoon stage, voices, Stop and interruptions
// (components/kiosk/kioskGameHypePlayer.ts), as a `ChantGame` with `news` set.
//
// The words are ours, fixed (kioskNewsPhrases.ts, kioskNewsDaysOff.ts), many of
// each, and picked by the date alone (`turn`), so the day's show is the same
// each time it's played, after a reload or a deploy too, and none comes back
// for two weeks or more (the owner, 2026-12-29: "too repetitive"). One shoutout
// a day, nothing covered twice (kioskNewsFacts.ts eachOnce), and a segment with
// nothing in it is left out, never filled. Only checked facts go in the gaps
// (lib/kioskNewsFacts.ts); no model writes anything. Our own lines never say
// "stop", "top", "turn", "home" or words like them: the wake listener hears the
// room. No real broadcaster's catchphrases, no song lyrics.
//
// Pure: test/kiosk-news.test.mjs runs it, and prints two sample shows with
// NEWS_SAMPLES=1.

/**
 * On every morning (the owner, 2026-12-28: "load up the news right now and
 * starting at the morning routine time moving forward"). A constant, not a
 * setting: while it's off nothing is drawn, fetched or said
 * (components/kiosk/useKioskNews.ts).
 */
export const NEWS_SHOW_ON: boolean = true;
/** The first morning, December 28, 2026 in Chicago: from 6 AM ("right now"), whatever the routine's time. */
export const NEWS_TRIAL = { on: true as boolean, from: Date.parse("2026-12-28T06:00:00-06:00"), until: Date.parse("2026-12-28T11:00:00-06:00") };
export function newsSwitchedOn(now: number, trial = NEWS_TRIAL): boolean {
  return NEWS_SHOW_ON || (trial.on && now >= trial.from && now < trial.until);
}

/** The trial's morning is a day off whatever the school calendar has loaded (the owner: "non school day"). */
export function newsSchoolDay(schoolDay: boolean, now: number, trial = NEWS_TRIAL): boolean {
  return schoolDay && !(trial.on && now >= trial.from - 60 * 60_000 && now < trial.until);
}

// ── When it's offered ───────────────────────────────────────────────────────

/** Minutes since midnight: a day without school and without a morning routine opens at 8; every day off closes at 11. */
export const NEWS_OPENS_MIN = 8 * 60;
export const NEWS_CLOSES_MIN = 11 * 60;
/** On a school day: without a morning routine: from an hour before the first departure… */
export const NEWS_BEFORE_DEPARTURE_MIN = 60;
const NIGHT_ENDS_MIN = 6 * 60;
/** …and over this long before that departure's countdown takes the screen. */
export const NEWS_BEFORE_BUS_MIN = 5;
/** A school day with no morning departure set. */
const SCHOOL_HOURS_MIN = { from: 7 * 60, until: 9 * 60 };
/** Not offered in the last minutes: the shortest show is under a minute, and the one on offer is worked out up to a minute earlier. */
export const NEWS_NEEDS_MS = 2.5 * 60_000;
/** The card gives way to a pill on Home after this long (a pop-up keeps the resting clock away). */
export const NEWS_CARD_MS = 30 * 60_000;
/** A second play costs nothing while the server still has the sound, so a kid who presses Stop can start again. */
export const NEWS_PLAYS = 4;
/** localStorage: the day, and how often it was played on this screen that day. Never the words. */
export const NEWS_PLAYS_KEY = "homehub.kiosk.newsShow";

interface BusLike { time: string; windowMinutes: number }

/**
 * When the news is on offer today, in ms, or null: the one rule. It opens at
 * the kids' morning routine's set start, never before 6. With no morning
 * routine today: 8 on a day off, an hour before the first departure on a
 * school day. A day off closes at 11; a school day's runs until 5 minutes before that departure's
 * countdown opens; it doesn't come back after the bus.
 */
export function newsWindow(input: {
  now: Date; schoolDay: boolean;
  /** Today's departures for the kids going (Kiosk.tsx's schoolDepartures); only the ones before noon count. */
  departures: readonly BusLike[];
  /** The earliest set start of today's morning routines, minutes since midnight; null without one. */
  routineStart?: number | null;
}): { from: number; until: number } | null {
  const at = (minutes: number) => { const time = new Date(input.now); time.setHours(0, minutes, 0, 0); return time.getTime(); };
  const first = NEWS_TRIAL.on && input.now.getTime() >= NEWS_TRIAL.from && input.now.getTime() < NEWS_TRIAL.until;
  const opens = first ? NIGHT_ENDS_MIN : input.routineStart == null ? null : Math.max(NIGHT_ENDS_MIN, input.routineStart);
  if (!input.schoolDay) return (opens ?? 0) < NEWS_CLOSES_MIN ? { from: at(opens ?? NEWS_OPENS_MIN), until: at(NEWS_CLOSES_MIN) } : null;
  const buses = input.departures.filter(bus => /^\d{2}:\d{2}$/.test(bus.time))
    .map(bus => ({ leaves: Number(bus.time.slice(0, 2)) * 60 + Number(bus.time.slice(3, 5)), windowMinutes: bus.windowMinutes })).filter(bus => bus.leaves < 12 * 60);
  if (buses.length === 0) return { from: at(opens ?? SCHOOL_HOURS_MIN.from), until: at(SCHOOL_HOURS_MIN.until) };
  const from = opens ?? Math.max(NIGHT_ENDS_MIN, Math.min(...buses.map(bus => bus.leaves)) - NEWS_BEFORE_DEPARTURE_MIN);
  const until = Math.min(...buses.map(bus => bus.leaves - bus.windowMinutes - NEWS_BEFORE_BUS_MIN));
  return until > from ? { from: at(from), until: at(until) } : null;
}

/** The earliest set start of the morning routines in the summary (minutes since midnight), or null. */
export function morningRoutineStart(routines: unknown): number | null {
  const starts = (Array.isArray(routines) ? routines : []).flatMap(routine => {
    const start = (routine as { startsAt?: unknown } | null)?.startsAt;
    const minutes = typeof start === "string" && isMorningRoutine(start) ? routineMinutes(start) : null;
    return minutes === null ? [] : [minutes];
  });
  return starts.length ? Math.min(...starts) : null;
}

/** Now is inside it, with time for a show, and it isn't night. */
export function newsOpen(window: { from: number; until: number } | null, now: number): boolean {
  return !!window && now >= window.from && now < window.until - NEWS_NEEDS_MS && !isQuietHour(new Date(now));
}

// ── Plays ───────────────────────────────────────────────────────────────────

/** Where each list of bits is up to, as counts of entries used, so nothing comes back until its whole list has been heard. */
export type BitList = "joke" | "trivia" | "forecast" | "interview" | "tale" | "challenge";
export type BitCursors = Readonly<Record<BitList, number>>;
const BIT_LISTS: readonly BitList[] = ["joke", "trivia", "forecast", "interview", "tale", "challenge"];
/** `from`: that day's show starts there; `next`: the one after it does. Counts only, never words. */
interface NewsMemory { day: string; plays: number; from: BitCursors | null; next: BitCursors | null }
function cursors(value: unknown): BitCursors | null {
  const all = value && typeof value === "object" ? value as Record<string, unknown> : {};
  return BIT_LISTS.every(list => Number.isSafeInteger(all[list]) && (all[list] as number) >= 0) ? Object.fromEntries(BIT_LISTS.map(list => [list, all[list]])) as BitCursors : null;
}
function newsMemory(raw: string | null | undefined): NewsMemory | null {
  try {
    const stored = JSON.parse(raw ?? "null") as { day?: unknown; plays?: unknown; from?: unknown; next?: unknown } | null;
    if (!stored || typeof stored.day !== "string" || !Number.isInteger(stored.plays)) return null;
    return { day: stored.day, plays: stored.plays as number, from: cursors(stored.from), next: cursors(stored.next) };
  } catch {
    return null;
  }
}
/** A screen that has never played one starts wherever the date says. */
function startingCursors(day: string): BitCursors {
  const n = Math.floor(Date.parse(`${day}T12:00:00Z`) / 86_400_000);
  return Object.fromEntries(BIT_LISTS.map(list => [list, n])) as BitCursors;
}
/** Where `day`'s show starts: the same all day, and only a day it was played uses anything up. */
export function newsCursors(raw: string | null | undefined, day: string): BitCursors {
  const memory = newsMemory(raw);
  return (memory?.day === day ? memory.from : memory?.next) ?? startingCursors(day);
}
export function newsPlaysLeft(raw: string | null | undefined, day: string): number {
  const memory = newsMemory(raw);
  return Math.max(0, NEWS_PLAYS - (memory?.day === day ? memory.plays : 0));
}
/** The entry to store as a play starts; `next` is the show's own (ChantGame.newsNext). */
export function newsPlaysAfter(raw: string | null | undefined, day: string, next?: BitCursors): string {
  const memory = newsMemory(raw);
  const from = newsCursors(raw, day);
  // A second, shorter play (less time before the bus) never gives back what the first used.
  const used = memory?.day === day ? memory.next : null;
  const after = Object.fromEntries(BIT_LISTS.map(list => [list, Math.max((next ?? from)[list], used?.[list] ?? 0)]));
  return JSON.stringify({ day, plays: NEWS_PLAYS - newsPlaysLeft(raw, day) + 1, from, next: after });
}

/**
 * How long one show may be, by newsSeconds, and its lines at most. A line is
 * one speech call, so more of them means looking at NEWS_SPEECH_LIMITS on the
 * server.
 */
export const NEWS_SIZE = { school: { lines: 34, seconds: 120 }, dayOff: { lines: 50, seconds: 180 } } as const;
/** The opening and closing sounds. */
const NEWS_SOUNDS_MS = 5_600;
/** One line at the announcers' pace: about 15 characters a second, its pause and the gap after it. */
const saidMs = (text: string, pauseMs = 0, holdMs = 0) => Math.max(Math.ceil((text.length * 1000) / 15) + 150, holdMs) + pauseMs;
/** About how long a show plays, its sounds included. */
export function newsSeconds(lines: ReadonlyArray<{ text: string; pauseMs?: number; holdMs?: number }>): number {
  return (NEWS_SOUNDS_MS + lines.reduce((sum, line) => sum + saidMs(line.text, line.pauseMs, line.holdMs), 0)) / 1000;
}
/** Bonus chores named in one show at most. */
const GRABS_MAX = { school: 2, dayOff: 3 } as const;
/** A kid's big day tomorrow. */
const SPECIAL = /(?<!\p{L})(?:concert|recital|performance|play|show|games?|match|meet|tournament|field trip|(?:spirit|picture|pajama|field) day|science fair|book fair|parade|birthday|party)(?!\p{L})/iu;
/** On a school day, events from here are "after school", and from 5 PM "tonight". Minutes since midnight. */
const AFTER_SCHOOL_MIN = 14 * 60 + 30;
const TONIGHT_MIN = 17 * 60;

type Bit = "joke" | "trivia" | "interview" | "tale" | "challenge";
type Segment = "hello" | "alert" | "school" | "schoolNews" | "leaving" | "schoolAhead" | "breakfast" | "weather" | "occasions" | "today" | "afterSchool" | "tonight" | "sports" | "results" | "shoutouts" | "grabs" | "reminders" | "dinner" | "townNews" | "countdown" | "tomorrow" | "history" | "goodbye"
  /** The day's silly bits, in the day's order (newsFormat). */
  | "bits";
/**
 * What each kind of day has, in order: what matters most first (the owner,
 * 2026-12-28: "more important stuff - love school news and weather"), the
 * silly bits last. Leaving something out for good is taking it off these lists.
 */
export const RUNDOWN: Readonly<Record<"school" | "dayOff", readonly Segment[]>> = {
  school: ["hello", "alert", "school", "schoolNews", "leaving", "breakfast", "schoolAhead", "weather", "occasions", "today", "afterSchool", "tonight", "tomorrow", "results", "shoutouts", "grabs", "reminders", "dinner", "countdown", "sports", "townNews", "history", "bits", "goodbye"],
  dayOff: ["hello", "alert", "school", "schoolNews", "schoolAhead", "weather", "occasions", "today", "tonight", "tomorrow", "results", "shoutouts", "grabs", "reminders", "breakfast", "dinner", "countdown", "sports", "townNews", "history", "bits", "goodbye"],
};
/** At most this many of each on any day (the owner, 2026-12-28: "1-2 jokes… 2 trivia questions max"); `other` is interviews, tales and challenges together. Bo's forecast isn't one of them. */
export const BIT_CAPS = { school: { joke: 1, trivia: 1, other: 1 }, dayOff: { joke: 2, trivia: 2, other: 2 } } as const;
const SILLY_BITS: readonly Bit[] = ["challenge", "interview", "tale"];
/**
 * The day's shape: who opens and closes, and the silly bits in their order.
 * Every show has a joke. A school day has a question too, and every other day
 * one more; a day off a question, one other, and last a second joke or a
 * second question by turns. That's the most there is: when time is short, all
 * but the joke go (newsShow).
 */
export function newsFormat(kind: "school" | "dayOff", day: number): { lead: "host" | "cohost"; bits: readonly Bit[] } {
  const lead = day % 2 ? "cohost" : "host";
  if (kind === "school") return { lead, bits: day % 2 ? ["trivia", SILLY_BITS[day % 3]!, "joke"] : ["joke", "trivia"] };
  const three: Bit[] = ["joke", "trivia", SILLY_BITS[day % 3]!];
  const first = Math.floor(day / 3) % 3;
  return { lead, bits: [...three.slice(first), ...three.slice(0, first), day % 2 ? "trivia" : "joke"] };
}

/** Who says it, a quiet moment before it, and how long it stays up at least. */
type Say = readonly [ShowRole, string, number?, number?];
/** Before a punchline, and before a trivia answer (long enough to shout one). */
const PUNCHLINE_MS = 900;
/** A short one ("It waves!") is said in under a second: it stays up this long before the groan, so it can be read and laughed at. */
export const PUNCHLINE_HOLD_MS = 1_500;
const ANSWER_MS = 4_000;
/** While the kitchen does the challenge. */
const CHALLENGE_MS = 7_000;

const KID_GAME = /(?<!\p{L})(?:games?|match|meet|tournament|scrimmage|vs)(?!\p{L})(?! night)/iu;
const NOT_KID_GAME = /(?:board|video|card|family) games?|game (?:night|day)/iu;
const ROUTINE = (morning: boolean) => (morning ? "morning routine" : "whole routine");

// ── Whose turn it is ────────────────────────────────────────────────────────

const shuffles = new WeakMap<readonly unknown[], readonly unknown[]>();
/** A list in an order of its own that never changes, so lists side by side here aren't heard side by side. */
function shuffled<T>(list: readonly T[]): readonly T[] {
  const known = shuffles.get(list) as readonly T[] | undefined;
  if (known) return known;
  let seed = [...JSON.stringify(list[0] ?? "")].reduce((sum, letter) => (Math.imul(sum, 31) + letter.charCodeAt(0)) >>> 0, list.length);
  const mixed = [...list];
  for (let i = mixed.length - 1; i > 0; i--) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const j = Math.floor((seed / 4294967296) * (i + 1));
    [mixed[i], mixed[j]] = [mixed[j]!, mixed[i]!];
  }
  shuffles.set(list, mixed);
  return mixed;
}
/**
 * The list's entry for its `n`th turn: every entry once before any comes back.
 * `n` is a count worked out from the date (the day itself; half of it for what
 * is heard every other day), so nothing has to be remembered. Entries with the
 * wake name in them are never in the running.
 */
export function turn<T>(list: readonly T[], n: number, wakeName: string | null = null): T {
  const all = shuffled(list);
  const fine = wakeName ? all.filter(entry => !saysName(JSON.stringify(entry), wakeName)) : all;
  const from = fine.length ? fine : all;
  return from[((n % from.length) + from.length) % from.length]!;
}

/** The first line of every news show: the family's network (networkLine), or the kitchen's without a plain name. */
export function newsOpening(familyName: string | undefined): string {
  return `${networkLine(familyName, "News") ?? "Live from your very own kitchen!"} It's the family news!`;
}

/**
 * The show's own whole lines that say nothing about this household or its day,
 * for lib/kioskShowFixedLines.ts. A list that isn't named here is never kept:
 * leave out any with a gap, and any that says something about today even
 * without one (the days off, MORE, the shoutouts).
 */
export const NEWS_FIXED_LINES: readonly string[] = [
  ...words.HELLOS, ...words.SLOW_HELLOS, ...words.PENNY_HELLOS, ...words.CALENDAR_LEADS,
  ...words.JOKE_LEADS, ...words.TALE_LEADS, ...words.CHALLENGE_DONE, ...words.CORRECTIONS,
  ...[...words.GROANS, ...words.MORE_GROANS, ...words.THINKING, ...words.MORE_THINKING].map(([, text]) => text),
  words.TAGLINE, ...words.GOODBYES, ...words.WALT_GOODBYES, ...words.SIGN_OFFS,
];

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
function ordinal(n: number): string {
  const tens = n % 100;
  return `${n}${tens >= 11 && tens <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
}

/** The gaps filled in, in one pass: a title that says "{time}" is just words. */
function fill(template: string, words: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_, key: string) => words[key] ?? "");
}

/** One piece of a segment. `need` is how soon it's given a place when there isn't time for everything: 0 always, then the owner's order (NEED). */
interface Piece {
  need: number; lines: readonly Say[];
  /** The bit it uses up: the list, and how far along. */
  used?: readonly [BitList, number];
  /** One of today's events. */
  event?: boolean;
  /** Only for fun: it goes before anything else does. */
  silly?: boolean;
  /** Pieces that follow on from each other ("Also tomorrow"): once one has no place, the later ones have none. */
  after?: string;
}
/** What gets a place first (the owner, 2026-12-28). Fractions order things within a kind. */
const NEED = { school: 1, weather: 2, events: 3, results: 4, shoutouts: 5, reminders: 6, dinner: 7, sports: 8, history: 9, silly: 10 } as const;
/** Nice to know, once the kids have had their shoutouts and reminders: school breakfast, a school change more than a week off, tomorrow's weather and the rest of tomorrow. */
const DETAIL = NEED.reminders + 0.2;

const NAMED_SKY: Readonly<Record<Sky, string>> = { sun: "sunshine", partly: "sun and clouds", cloud: "clouds", fog: "fog", rain: "rain", snow: "snow", storm: "thunderstorms" };
const degrees = (n: number) => (n < 0 ? `${-n} below zero` : `${n}`);
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** "7 PM" as people say it: "tonight at 7", "this morning at 10:30", "today at 1". */
export function whenWords(time: string): string {
  const [, clock, half] = /^(\d{1,2}(?::\d{2})?) (AM|PM)$/.exec(time) ?? [];
  if (!clock) return `today at ${time}`;
  const hour = Number(clock.split(":")[0]);
  return `${half === "AM" ? "this morning" : hour >= 5 && hour < 12 ? "tonight" : "today"} at ${clock}`;
}
const ACTIVITY = "(?:basketball|hockey|soccer|football|baseball|softball|volleyball|lacrosse|wrestling|gymnastics|tennis|golf|track|dance|ballet|swim|swimming|skating|karate|piano|violin|guitar|drum|choir|band|robotics|chess|art|theater|cub scouts|scouts)";
const HAS_A = new RegExp(`^${ACTIVITY} (?:game|match|meet|tournament|scrimmage|recital|lesson|class|concert)$`, "iu");
const HAS = new RegExp(`^${ACTIVITY}(?: (?:practice|tryouts|lessons|rehearsal|club))?$`, "iu");
const ITS_DAY = /^(?:picture|library|library book|pajama|spirit|gym|field|field trip|crazy hair|show and tell) day$/iu;
/**
 * "Will has a basketball game", for one or two kids and a title made only of
 * words known to read right that way; anything else is null and keeps its own
 * title, word for word.
 */
export function hasLine(event: Pick<NewsEvent, "title" | "who" | "family" | "named">): string | null {
  if (event.family || event.named || event.who.length === 0 || event.who.length > 2) return null;
  const title = event.title.toLowerCase();
  const has = `${joinWords(event.who)} ${event.who.length > 1 ? "have" : "has"}`;
  if (HAS_A.test(title)) return `${has} ${/^[aeiou]/.test(title) ? "an" : "a"} ${title}`;
  return HAS.test(title) ? `${has} ${title}` : null;
}

/** Plainly: a fact said the same way twice isn't a line said twice. `cheer`: the day's one GAME_DAY line. */
function eventLine(event: NewsEvent, cheer: string | null): string {
  const names = event.family ? "the whole family" : joinWords(event.who);
  const has = hasLine(event);
  const whose = names && !event.named && !(event.family && /\bfamily\b/i.test(event.title));
  const line = has && event.time ? `${has} ${whenWords(event.time).replace(/^today /, "")}!`
    : !event.time && event.who.length && !event.named && ITS_DAY.test(event.title) ? `Today is ${event.title.toLowerCase()} for ${names}!`
    : event.time ? (whose ? `${capital(names)}: ${event.title}, at ${event.time}.` : `At ${event.time}: ${event.title}!`)
    : whose ? `All day today for ${names}: ${event.title}!` : `All day today: ${event.title}!`;
  return cheer && kidGame(event) ? fill(cheer, { line }) : line;
}
const kidGame = (event: NewsEvent) => event.who.length > 0 && event.time !== null && KID_GAME.test(event.title) && !NOT_KID_GAME.test(event.title);
function tomorrowLine(event: NewsEvent, also: boolean): string {
  const has = hasLine(event);
  if (has) return `${also ? "Also tomorrow" : "Coming up tomorrow"}, ${has}${event.time ? ` at ${event.time}` : ""}.`;
  return `${also ? "Also tomorrow" : "Coming up tomorrow"}: ${tomorrowEvent(event)}.`;
}
function tomorrowEvent(event: NewsEvent): string {
  const names = event.family ? "the whole family" : joinWords(event.who);
  return `${event.title}${names && !event.named ? ` for ${names}` : ""}${event.time ? `, at ${event.time}` : ""}`;
}

/** "$1.20", "35 cents". */
const moneyWords = (cents: number) => (cents < 100 ? `${cents} ${cents === 1 ? "cent" : "cents"}` : `$${Math.floor(cents / 100)}${cents % 100 ? `.${String(cents % 100).padStart(2, "0")}` : ""}`);
const starWords = (stars: number) => `${stars} ${stars === 1 ? "star" : "stars"}`;
/** Said to the kid, right after their name. */
function shoutLine(shout: Shout): string {
  switch (shout.kind) {
    case "earned": return `You earned ${starWords(shout.stars)} in the last seven days!`;
    case "goal": return `You have enough stars for a big goal${shout.title ? `: ${shout.title}` : ""}!`;
    case "toGo": return `You're ${starWords(shout.stars)} away from a goal${shout.title ? `: ${shout.title}` : ""}! Keep going.`;
    case "enough": return "You've earned enough stars for a reward!";
    case "done": return `You already finished the ${ROUTINE(shout.morning)} today!`;
    case "streak": return `You've finished the ${ROUTINE(shout.morning)} ${shout.times} times in a row! That's a real streak.`;
    case "grew": return `Your Invest money has grown by ${moneyWords(shout.cents)}. That's what patience pays.`;
    case "give": return "You have money set aside in the Give jar to help others. That says a lot about you.";
  }
}
/** What a kid's shoutouts are about, by turns; "done" isn't in it, since a routine finished between two plays would change the day's shoutout. */
const SHOUT_TURNS: ReadonlyArray<readonly Shout["kind"][] | null> = [["earned"], ["goal", "toGo", "enough"], null, ["streak"], ["grew"], ["give"], null];
/**
 * The day's one shoutout (the owner, 2026-12-29: "only one shoutout per day in
 * total"). Kids take turns by the date, then a day for all of them together, so
 * each has as many as the others; nothing says whose turn it isn't.
 */
function shoutout(kids: NewsFacts["shoutouts"], day: number, wakeName: string | null): string[] {
  if (kids.length === 0) return [];
  const turns = kids.length > 1 ? kids.length + 1 : 1;
  const round = Math.floor(day / turns);
  const open = (who: string) => fill(turn(words.SHOUT_OPENS, day, wakeName), { kid: who });
  const kid = kids[day % turns];
  if (!kid) return [open(joinWords(kids.map(one => one.who))), turn(words.TEAM_SHOUTS, round, wakeName)];
  let about: Shout | undefined;
  // This round's kind, or the nearest after it there's something true for.
  for (let i = 0; i < SHOUT_TURNS.length && !about; i++) {
    const kinds = SHOUT_TURNS[(round + i) % SHOUT_TURNS.length];
    if (!kinds) break;
    about = kid.facts.find(fact => kinds.includes(fact.kind));
  }
  return [open(kid.who), about ? shoutLine(about) : turn(words.WARM, day, wakeName)];
}

/** Bonus chores anyone may take, as an invitation; ones whose title isn't said go together in one line. */
function grabLines(grabs: NewsFacts["grabs"], lead: string): string[] {
  const worth = (stars: number) => (stars > 0 ? `, worth ${starWords(stars)}` : "");
  const plain = grabs.filter(chore => chore.title === null);
  const stars = [...new Set(plain.map(chore => chore.stars).filter(n => n > 0))];
  const lines = [
    ...grabs.filter(chore => chore.title !== null).map(chore => `Up for grabs: ${chore.title}${worth(chore.stars)}!`),
    ...(plain.length === 1 ? [`There's ${grabs.length > 1 ? "one more" : "a"} bonus chore up for grabs${worth(plain[0]!.stars)}!`] : []),
    ...(plain.length > 1 ? [`There are ${plain.length} ${plain.length < grabs.length ? "more " : ""}bonus chores up for grabs${plain.every(chore => chore.stars > 0) ? `, worth ${stars.length === 1 ? `${starWords(stars[0]!)} each` : joinWords(plain.map(chore => starWords(chore.stars)))}` : ""}!`] : []),
  ];
  return lines.map((line, i) => (i === 0 ? `${lead} ${line}` : line));
}

/**
 * Each segment's pieces, [] when there's nothing to say. Supplied items later
 * (local news, a kid's score) would be one more segment here and in RUNDOWN,
 * their words through `sayable` like everyone else's.
 */
function segments(facts: NewsFacts, day: number, from: BitCursors): Record<Segment, Piece[]> {
  const { lead, bits } = newsFormat(facts.kind === "school" ? "school" : "dayOff", day);
  const second = lead === "host" ? "cohost" : "host";
  const flip = lead === "host" ? 0 : 1;
  const date = new Date(`${facts.date}T12:00:00Z`);
  /** Today's entry of a list that may be heard on any day; `half`: one heard only every other day, by who opens; `third`: every third. */
  const daily = <T,>(list: readonly T[]): T => turn(list, day, facts.wakeName);
  const half = <T,>(list: readonly T[]): T => turn(list, Math.floor(day / 2), facts.wakeName);
  const third = <T,>(list: readonly T[]): T => turn(list, Math.floor(day / 3), facts.wakeName);
  const piece = (need: number, ...lines: Say[]): Piece & { uses: (list: BitList, n: number) => Piece } => ({ need, lines, uses: (list, n) => ({ need, lines, used: [list, n], silly: list !== "forecast" }) });
  const school = facts.kind === "school";
  const { weather, schoolHours, alert, dayOff } = facts;

  // A day off: why, and one idea that fits the weather. Summer says it on its first and last day only.
  const offLines = dayOff ? breakLines(dayOff.reason, dayOff.place) : null;
  const raining = !!weather && weather.sky === "rain" && !weather.maybe;
  const ideas = DAY_OFF_IDEAS[alert || !weather ? "any" : facts.snowOutside && weather.high >= 10 ? "snow" : raining ? "wet" : weather.high <= 35 ? "cold" : weather.high >= 60 && (weather.sky === "sun" || weather.sky === "partly") ? "warm" : "any"];

  const weatherPieces: Piece[] = [];
  // Bo's prediction only with the real forecast right behind it, and never on a day with a warning.
  if (weather && !alert && (!school || schoolHours)) {
    weatherPieces.push(piece(NEED.weather + 0.4, ["rookie", PREDICTIONS[from.forecast % PREDICTIONS.length]], ["cohost", daily(words.CORRECTIONS)]).uses("forecast", from.forecast));
  }
  const begins = facts.wetFrom ? `The ${NAMED_SKY[facts.wetFrom.sky]} should begin around ${facts.wetFrom.from}.` : "";
  const gear = (cold: boolean, snow: boolean, rain: boolean) => {
    const things = [...(cold ? ["hats", "mittens"] : []), ...(snow ? ["boots", "snow pants"] : rain ? ["a raincoat"] : [])];
    return things.length ? fill(daily(words.GEAR), { gear: joinWords(things) }) : "";
  };
  if (school && schoolHours) {
    const { high, low, feels, wet, snowOnGround } = schoolHours;
    const range = high === low ? `about ${degrees(high)} degrees` : `${degrees(low)} to ${degrees(high)} degrees`;
    weatherPieces.push(piece(NEED.weather, ["cohost", fill(daily(words.SCHOOL_HOURS), { range, wet: wet ? `, with ${NAMED_SKY[wet.sky]} in the forecast from ${wet.from}` : "" })]));
    const wear = gear(feels <= 32, wet?.sky === "snow" || snowOnGround, wet?.sky === "rain");
    if (wear) weatherPieces.push(piece(NEED.weather + 0.1, ["host", feels <= 32 ? `It could feel like ${degrees(feels)}. ${wear}` : wear]));
    // After school, then.
    if (begins && !wet) weatherPieces.push(piece(NEED.weather + 0.2, ["cohost", begins]));
  } else if (weather) {
    const { sky, maybe, high, low } = weather;
    const what = sky === "storm" ? "a thunderstorm" : sky;
    weatherPieces.push(piece(NEED.weather, ["cohost", `${maybe ? fill(daily(words.MAYBE), { what }) : daily(words.SKY[sky])}, with a high of ${degrees(high)} and a low of ${degrees(low)}.`]));
    if (begins) weatherPieces.push(piece(NEED.weather + 0.2, ["host", begins]));
    // On a day off Bo's idea has the weather in it already.
    const wear = high >= 85 ? daily(words.HOT) : offLines ? "" : gear(high <= 32, facts.snowOutside, raining);
    if (wear) weatherPieces.push(piece(NEED.weather + 0.3, ["host", wear]));
  }
  if (facts.recess.length) {
    const outside = ({ temp, feels, sky }: NewsFacts["recess"][number]) => `about ${degrees(temp)} degrees${Math.abs(feels - temp) >= 5 ? `, feeling like ${degrees(feels)}` : ""}, with ${NAMED_SKY[sky]}`;
    const when = ({ time, who }: NewsFacts["recess"][number]) => `${time}${who ? ` for ${joinWords(who)}` : ""}`;
    const [first, next] = facts.recess as [NewsFacts["recess"][number], NewsFacts["recess"][number]?];
    const same = next && outside(first) === outside(next);
    weatherPieces.push(piece(NEED.weather + 0.3, ["host", `Recess at ${when(first)}${same ? ` and ${when(next)}` : ""}: ${outside(first)}.${next && !same ? ` At ${when(next)}: ${outside(next)}.` : ""}`]));
  }
  // Only when there's something to get ready for tonight.
  if (facts.tomorrowWeather && !facts.tomorrowWeather.maybe && ["rain", "snow", "storm"].includes(facts.tomorrowWeather.sky)) {
    weatherPieces.push(piece(DETAIL, ["cohost", `Tomorrow's weather: ${NAMED_SKY[facts.tomorrowWeather.sky]}, with a high of ${degrees(facts.tomorrowWeather.high)}.`]));
  }

  const schoolPieces: Piece[] = [];
  if (offLines) {
    schoolPieces.push(piece(NEED.school, ["host", daily(offLines)]), piece(NEED.dinner + 0.1, ["rookie", daily(ideas)]));
  } else if (facts.school && facts.school.kind !== "off") {
    const { kind, delay, time, rotationDay } = facts.school;
    const which = rotationDay ? ` It's Day ${rotationDay}.` : "";
    if (kind === "late") schoolPieces.push(piece(NEED.school, ["host", `School news! There's a late start today${delay ? `, ${delay} later than usual` : time ? `. School starts at ${time}` : ""}.${which}`]));
    else if (kind === "early") schoolPieces.push(piece(NEED.school, ["host", `School news! There's an early release today${time ? `, at ${time}` : ""}.${which}`]));
    else schoolPieces.push(piece(NEED.school, ["host", `${daily(words.SCHOOL_ON)}${which}`]));
  }

  const schoolAhead: Piece[] = [];
  // In the middle of a break nobody needs telling there's none tomorrow either.
  if (facts.tomorrowSchool && !(facts.tomorrowSchool === "off" && dayOff)) schoolAhead.push(piece(NEED.school + 0.2, ["host", daily(SCHOOL_CHANGES_TOMORROW[facts.tomorrowSchool])]));
  facts.schoolAhead.forEach((ahead, i) => {
    const what = ahead.kind === "off" ? "there's no school" : ahead.kind === "late" ? "school has a late start" : "school lets out early";
    schoolAhead.push({ ...piece(NEED.school + 0.4, [i ? "host" : "cohost", i ? `Also, ${what} ${ahead.day}.` : fill(daily(SCHOOL_AHEAD), { what, day: ahead.day })]), after: "ahead" });
  });
  if (facts.schoolBack && facts.schoolBack !== "tomorrow" && dayOff?.place === "first") schoolAhead.push(piece(NEED.school + 0.3, ["cohost", `School is back ${facts.schoolBack}.`]));
  // An ordinary Sunday; "a late start tomorrow" says it already.
  if (facts.schoolBack === "tomorrow" && !dayOff && !facts.tomorrowSchool) schoolAhead.push(piece(NEED.school + 0.3, ["host", turn(SCHOOL_TOMORROW, Math.floor(day / 7), facts.wakeName)]));

  // The day in order; one lead before the first of it, one cheer for a kid's game. Nothing on it: nothing said.
  const events = facts.today.slice(0, TODAY_MAX);
  const firstGame = events.find(kidGame);
  const told = events.map((event, i): Piece & { at: number } => {
    const line: Say = [(i + flip) % 2 ? "host" : "cohost", eventLine(event, event === firstGame ? daily(words.GAME_DAY) : null)];
    return { ...(i === 0 ? piece(NEED.events, [lead, daily(words.CALENDAR_LEADS)], line) : piece(NEED.events, line)), event: true, at: event.minutes ?? 0 };
  });
  const today = told.filter(event => event.at < (school ? AFTER_SCHOOL_MIN : TONIGHT_MIN));
  const afterSchool = school ? told.filter(event => event.at >= AFTER_SCHOOL_MIN && event.at < TONIGHT_MIN) : [];
  const tonight: Piece[] = told.filter(event => event.at >= TONIGHT_MIN);
  if (facts.today.length > TODAY_MAX || facts.moreToday) tonight.push(piece(NEED.events - 0.1, ["host", daily(words.MORE)]));

  const entry = <T,>(list: readonly T[], n: number, stride = 1): T => list[(n * stride) % list.length];
  /** The next one from `n` that doesn't have the wake name in it. */
  const fine = <T,>(list: readonly T[], n: number, stride = 1): number => {
    for (let i = n; facts.wakeName && i < n + list.length; i++) if (!saysName(JSON.stringify(entry(list, i, stride)), facts.wakeName)) return i;
    return n;
  };
  // `i` is 1 for an encore, every other day off: the list's next entry, and phrases of its own.
  const bit: Record<Bit, (i: number, need: number) => Piece> = {
    joke: (i, need) => {
      // Neighbours in the list are often about the same animal: walk it in long steps.
      const n = fine(JOKES, from.joke + i, 62);
      const [setup, punchline] = entry(JOKES, n, 62);
      const opening: Say[] = i ? [["rookie", `${half(words.MORE_JOKES)} ${setup}`]] : [[lead, daily(words.JOKE_LEADS)], ["rookie", setup]];
      return piece(need, ...opening, ["rookie", punchline, PUNCHLINE_MS, PUNCHLINE_HOLD_MS], i ? half(words.MORE_GROANS) : daily(words.GROANS)).uses("joke", n);
    },
    trivia: (i, need) => {
      const n = fine(TRIVIA, from.trivia + i, Math.floor(TRIVIA.length / 2));
      // Half a list on each time: one show's two questions are never on the same subject.
      const [question, answer] = entry(TRIVIA, n, Math.floor(TRIVIA.length / 2));
      const asks = i ? second : lead;
      // Never the one asking.
      return piece(need, [asks, `${i ? half(words.MORE_TRIVIA) : daily(words.TRIVIA_LEADS)} ${question}`], i ? half(words.MORE_THINKING) : half(lead === "host" ? WALT_THINKING : BO_THINKING), [asks, `The answer? ${answer}`, ANSWER_MS]).uses("trivia", n);
    },
    interview: (i, need) => {
      const n = fine(INTERVIEWS, from.interview + i);
      return piece(need, ...entry(INTERVIEWS, n)).uses("interview", n);
    },
    tale: (i, need) => {
      const n = fine(TALES, from.tale + i);
      return piece(need, ["host", third(words.TALE_LEADS)], ...entry(TALES, n).map(text => ["cohost", text] as const)).uses("tale", n);
    },
    challenge: (i, need) => {
      const n = fine(CHALLENGES, from.challenge + i);
      return piece(need, [second, `${third(words.CHALLENGE_LEADS)} ${entry(CHALLENGES, n)}`], ["rookie", third(words.CHALLENGE_DONE), CHALLENGE_MS]).uses("challenge", n);
    },
  };
  // Never "bonus trivia" without the trivia: each waits for the ones before it, and the joke has its place already.
  // Nor a second one on a day with nothing on: a quiet day is a shorter show.
  const fun = bits.filter((kind, i) => events.length > 0 || bits.indexOf(kind) === i).map((kind, i): Piece => {
    const again = bits.slice(0, i).filter(other => other === kind).length;
    return kind === "joke" && !again ? bit.joke(0, 0) : { ...bit[kind](again, NEED.silly + (again ? 0.2 : kind === "trivia" ? 0 : 0.1)), after: "silly" };
  });

  // What a parent or the assistant sent in (NewsFacts.items), each sentence a line of its own.
  const items = (kind: NewsItem["kind"], kid = false) => facts.items.filter(item => item.kind === kind && !!item.kid === kid);
  const sent = (item: NewsItem, first: "host" | "cohost"): Say[] => item.text.map((text, i) => [i % 2 ? (first === "host" ? "cohost" : "host") : first, text] as const);
  // The kids' own results: a drumroll for the first and one cheer after the last, which is the day's shoutout.
  const scores = items("score", true).slice(0, 3);
  const stars = [...new Set(scores.map(item => item.kid!))];
  const cheer = stars.length > 1 ? words.RESULT_CHEERS_ALL : words.RESULT_CHEERS[scores.some(item => item.outcome === "loss") ? "loss" : scores.at(-1)?.outcome ?? "none"];
  const results: Piece[] = scores.length === 0 ? [] : [piece(NEED.results,
    [lead, fill(daily(words.RESULT_LEADS), { kid: joinWords(stars) })],
    ...scores.flatMap((item, i) => sent(item, i % 2 ? lead : second)),
    ["rookie", fill(daily(cheer), { kid: joinWords(stars) })])];
  const desk = (list: NewsItem[], need: number, after: string) => list.slice(0, 2).map((item, i) => ({ ...piece(need + i * 0.1, ...sent(item, i ? lead : second)), after }));
  const cheered = scores.length > 0 ? [] : shoutout(facts.shoutouts, day, facts.wakeName);

  // A game or a recital tomorrow before the rest, and the third only when there's plenty of time.
  const tomorrow = facts.tomorrow.slice(0, TOMORROW_MAX).map((event, i): Piece => ({ ...piece(SPECIAL.test(event.title) && i < 2 ? NEED.results + 0.5 : DETAIL + 0.1, ["host", tomorrowLine(event, i > 0)]), after: "tomorrow" }));
  // The same chores wait for days: every third morning, and not always the same ones first.
  const chores = day % 3 === 0 ? facts.grabs.map((_, i, all) => all[(i + Math.floor(day / 3)) % all.length]!) : [];

  return {
    // Kept to itself, like the goodbye: a set opening the kids can learn would go here.
    hello: [piece(0,
      [lead, newsOpening(facts.familyName ?? undefined)],
      [lead, `Good morning! It's ${DAY_NAMES[date.getUTCDay()]}, ${MONTHS[date.getUTCMonth()]} ${ordinal(date.getUTCDate())}. I'm ${lead === "host" ? "Penny Playbook" : "Big Walt"}.`]),
      // The other one's hello is only for fun.
      { ...piece(NEED.silly - 0.1, [second, half(lead === "cohost" ? words.PENNY_HELLOS : facts.kind === "weekend" || facts.kind === "noSchool" ? words.SLOW_HELLOS : words.HELLOS)]), silly: true }],
    // First, and plainly.
    alert: alert ? [piece(0.5, [lead, `First, a weather alert. ${alert.event}${alert.until ? `, ${alert.until}` : ""}. Grown-ups, please check the details.`])] : [],
    weather: weatherPieces,
    school: schoolPieces,
    schoolAhead,
    leaving: facts.leaving.map((bus, i) => piece(NEED.school, i ? ["cohost", `And ${bus.name}, at ${bus.time}.`] : ["host", fill(daily(words.BUS), { name: bus.name, time: bus.time })])),
    reminders: facts.reminders.map((reminder, i) => piece(NEED.reminders, i % 2 ? ["host", `${reminder.who}: ${reminder.title}.`] : ["cohost", i ? `${reminder.who}: ${reminder.title}.` : fill(daily(words.REMINDERS), reminder)])),
    breakfast: school ? (facts.school?.breakfast ? [piece(DETAIL, ["rookie", fill(daily(words.SCHOOL_BREAKFAST), { meal: facts.school.breakfast })])] : [])
      : facts.breakfast ? [piece(NEED.dinner + 0.1, ["rookie", fill(daily(words.BREAKFAST), { meal: facts.breakfast })])] : [],
    occasions: facts.occasions.slice(0, OCCASIONS_MAX).map((occasion, i) => piece(NEED.weather - 0.1, i ? [i % 2 ? "cohost" : "host", occasion.text] : ["host", `${daily(words.OCCASION_LEADS[occasion.daysAway === 0 ? "today" : "tomorrow"])} ${occasion.text}`])),
    today, afterSchool, tonight,
    dinner: facts.dinner ? [piece(NEED.dinner, ["rookie", fill(daily(words.DINNER), { meal: facts.dinner })])] : [],
    results,
    schoolNews: desk(items("school"), NEED.school, "schoolNews"),
    townNews: desk(items("local"), NEED.sports + 0.3, "townNews"),
    shoutouts: cheered.length ? [piece(NEED.shoutouts, ...cheered.map((line, i) => [i ? lead : second, line] as const))] : [],
    grabs: grabLines(chores.slice(0, GRABS_MAX[school ? "school" : "dayOff"]), third(words.CHORE_LEADS)).map((line, i) => ({ ...piece(NEED.reminders + 0.1, [i % 2 ? "cohost" : "host", line]), after: "grabs" })),
    history: facts.history ? [piece(NEED.history, [second, facts.history])] : [],
    bits: fun,
    sports: [
      ...(facts.game ? [piece(NEED.sports, ["cohost", fill(daily(words.GAME), { team: facts.game.team, when: whenWords(facts.game.time) })])] : []),
      ...[...items("score"), ...items("team")].slice(0, 2).map((item, i) => piece(NEED.sports + 0.1, ...sent(item, i ? "host" : "cohost"))),
      ...facts.headlines.slice(0, school ? 1 : 2).map((headline, i) => piece(NEED.sports + 0.2, [i ? "host" : "cohost", fill(words.HEADLINE[i], { headline })])),
    ],
    tomorrow,
    countdown: facts.countdowns.map(({ name, days }, i) => piece(NEED.dinner + 0.2, [i ? "host" : "cohost", days === 0 ? `The big countdown says today is the day: ${name}!` : i ? `And ${name}: ${days === 1 ? "one day" : `${days} days`} to go!` : fill(daily(words.COUNTDOWN), { days: days === 1 ? "just one day" : `${days} days`, name })])),
    goodbye: [piece(0, ...(lead === "host" ? [["host", half(words.GOODBYES)] as const] : [["host", words.TAGLINE] as const, ["cohost", half(words.WALT_GOODBYES)] as const]), ["rookie", daily(words.SIGN_OFFS)])],
  };
}
const WALT_THINKING = words.THINKING.filter(([role]) => role === "cohost");
const BO_THINKING = words.THINKING.filter(([role]) => role === "rookie");

/** A minute old at most when it's tapped (useKioskNews.ts), and the two sounds. */
const NEWS_SPARE_MS = 60_000 + NEWS_SOUNDS_MS;

/**
 * The day's show, in its rundown's order. When it would be too long
 * (NEWS_SIZE), or wouldn't be over in `roomMs`, what's needed least goes first
 * (Piece.need); hello, one joke and goodbye always stay (there's time for them
 * whenever the show is on offer: NEWS_NEEDS_MS). `next` is where the lists of
 * bits are up to after it.
 */
export function newsShow(facts: NewsFacts, roomMs = Infinity, from = startingCursors(facts.date)): { lines: ShowLine[]; next: BitCursors } {
  const day = Math.floor(Date.parse(`${facts.date}T12:00:00Z`) / 86_400_000);
  const said = segments(facts, day, from);
  const kind = facts.kind === "school" ? "school" : "dayOff";
  const size = NEWS_SIZE[kind];
  const pieces = RUNDOWN[kind].flatMap(segment => said[segment])
    .map((piece, order) => ({ ...piece, order, silly: !!piece.silly && piece.need > 0, lines: piece.lines.filter(line => lineOk(line[1]) && !saysName(line[1], facts.wakeName)), all: piece.lines.length }))
    // Never half a piece (a riddle without its answer, a lead with no news): only the hello and the goodbye can lose a line.
    .filter(piece => piece.lines.length === piece.all || (piece.need === 0 && !piece.used));
  type Whole = (typeof pieces)[number];
  const fit = (list: readonly Whole[], ms: number, limitMs: number, lineMs: (line: Say) => number, limitLines: number) => {
    let lines = 0;
    const missed = new Set<string>();
    return list.filter(piece => {
      const more = piece.lines.reduce((sum, line) => sum + lineMs(line), 0);
      if (piece.need > 0 && ((piece.after && missed.has(piece.after)) || ms + more > limitMs || lines + piece.lines.length > limitLines)) {
        if (piece.after) missed.add(piece.after);
        return false;
      }
      ms += more; lines += piece.lines.length;
      return true;
    });
  };
  const byNeed = [...pieces].sort((a, b) => a.need - b.need || a.order - b.order);
  const whole = fit(byNeed, NEWS_SOUNDS_MS, size.seconds * 1000, line => saidMs(line[1], line[2], line[3]), size.lines);
  // Then what there's time for, by the player's own slow estimate of each line, so it never has to skip. Only ever
  // less of the whole show, so a later, shorter play says nothing new.
  const fits = fit(whole, NEWS_SPARE_MS, roomMs, line => hypeStepMs({ text: line[1], pauseMs: line[2], holdMs: line[3] }), Infinity);
  // Anything real had to go: then nothing silly stays but the one joke.
  const chosen = pieces.every(piece => piece.silly || fits.includes(piece)) ? fits : fits.filter(piece => !piece.silly);
  // No room for all of today: the same show again, with a line that says where the rest is.
  if (!facts.moreToday && facts.today.length > chosen.filter(piece => piece.event).length) return newsShow({ ...facts, moreToday: true }, roomMs, from);
  const next = { ...from };
  for (const { used } of chosen) if (used) next[used[0]] = Math.max(next[used[0]], used[1] + 1);
  return { lines: chosen.sort((a, b) => a.order - b.order).flatMap(piece => piece.lines.map(([role, text, pauseMs, holdMs]) => ({ role, text, ...(pauseMs ? { pauseMs } : {}), ...(holdMs ? { holdMs } : {}) }))), next };
}

// ── The show as the player and the stage know it ────────────────────────────

/** `at` is the window's end: the show is cut to be over by then, and the player ends it there, like a hype at the game's start. */
export function newsGame(facts: NewsFacts, until: number, now: number, from?: BitCursors): ChantGame {
  const { lines, next } = newsShow(facts, until - now, from);
  return { teamShort: "Family news", sport: "other", startsAt: new Date(until).toISOString(), at: until, show: lines, news: facts.date, newsNext: next };
}

export function newsKey(day: string): string {
  return `news:${day}`;
}

/** The card: quiet (no chime, nothing said), behind every other pop-up until it plays. */
export function newsPopup(day: string, playing: boolean): PopupItem {
  return {
    key: newsKey(day), kind: "game", news: true, tone: "primary", title: "Your family news is ready", detail: "With Penny, Big Walt and Bo", silent: true,
    ...(playing ? {} : { last: true }), showMs: playing ? 24 * 60 * 60_000 : NEWS_CARD_MS,
  };
}
export function newsPill(day: string): HomePill {
  return { key: "game", kind: "game", news: true, tone: "primary", text: "Family news", label: "Family news. Open the Play the news button.", popupKey: newsKey(day) };
}
