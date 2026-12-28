import type { ChantGame, ShowLine, ShowRole } from "./kioskGameChant.ts";
import { hypeStepMs, networkLine } from "./kioskGameHype.ts";
import { CHALLENGES, CORRECTIONS, GROANS, INTERVIEWS, JOKES, PREDICTIONS, TALES, THINKING, TRIVIA } from "./kioskNewsBits.ts";
import { joinWords, lineOk, type NewsEvent, type NewsFacts, type NewsItem, type Shout, type Sky } from "./kioskNewsFacts.ts";
import { saysName } from "./kioskWakeName.ts";
import { isMorningRoutine, routineMinutes } from "./routineWindow.ts";
import { isQuietHour, type HomePill, type PopupItem } from "./kioskPopups.ts";

// ── The family news (the owner, 2026-12-27: "Could we run with this news thing with cartoons?") ──
//
// Penny Playbook, Big Walt and Bo Biscuit read one show a day around breakfast:
// weather, school, the family's day, dinner, the teams, and a silly sign-off
// from Bo. About 2 minutes on a school day, up to 5 on a day off (the owner,
// 2026-12-27); a day with less news is just shorter, never filled up with
// jokes (BIT_CAPS) or made-up facts. Real news comes first and goes last: when
// it doesn't all fit, the silly bits (kioskNewsBits.ts) go before any of it. School days
// and days off each have their own rundown (RUNDOWN) and tone, and a show that
// wouldn't be over before the bus countdown leaves out what matters least. It plays only on a tap. It is the pregame show's machinery
// with another script: the same cartoon stage, voices, Stop and interruptions
// (components/kiosk/kioskGameHypePlayer.ts), as a `ChantGame` with `news` set.
//
// The words are ours, fixed here, many of each, picked by the date so the day's
// show is the same each time it's played (a second play costs nothing new) and
// tomorrow's is different. Only checked facts go in the gaps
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
 * Lines and characters in one show at most, sounds and pauses included, at the
 * announcers' pace (about 15 characters a second): about 2 minutes on a school
 * day (2 and a half when it's full), up to 5 on a day off. A line is one speech call, so more of them means
 * looking at NEWS_SPEECH_LIMITS on the server.
 */
export const NEWS_SIZE = { school: { lines: 40, chars: 2_250 }, dayOff: { lines: 56, chars: 4_100 } } as const;
/** Bonus chores named in one show at most. */
const GRABS_MAX = { school: 2, dayOff: 3 } as const;
/** Family headlines read out for one day at most. */
const TODAY_MAX = 12;
/** A kid's big day tomorrow. */
const SPECIAL = /(?<!\p{L})(?:concert|recital|performance|play|show|games?|match|meet|tournament|field trip|(?:spirit|picture|pajama|field) day|science fair|book fair|parade|birthday|party)(?!\p{L})/iu;
const TOMORROW_MAX = 3;
/** On a school day, events from here are "after school", and from 5 PM "tonight". Minutes since midnight. */
const AFTER_SCHOOL_MIN = 14 * 60 + 30;
const TONIGHT_MIN = 17 * 60;

type Bit = "joke" | "trivia" | "interview" | "tale" | "challenge";
type Segment = "hello" | "alert" | "school" | "schoolNews" | "leaving" | "breakfast" | "weather" | "occasions" | "today" | "afterSchool" | "tonight" | "sports" | "results" | "shoutouts" | "grabs" | "reminders" | "dinner" | "townNews" | "countdown" | "tomorrow" | "history" | "goodbye"
  /** The day's silly bits, in the day's order (newsFormat). */
  | "bits";
/**
 * What each kind of day has, in order: what matters most first (the owner,
 * 2026-12-28: "more important stuff - love school news and weather"), the
 * silly bits last. Leaving something out for good is taking it off these lists.
 */
export const RUNDOWN: Readonly<Record<"school" | "dayOff", readonly Segment[]>> = {
  school: ["hello", "alert", "school", "schoolNews", "leaving", "breakfast", "weather", "occasions", "today", "afterSchool", "tonight", "sports", "results", "shoutouts", "grabs", "reminders", "dinner", "townNews", "countdown", "tomorrow", "history", "bits", "goodbye"],
  dayOff: ["hello", "alert", "school", "schoolNews", "weather", "occasions", "breakfast", "today", "tonight", "sports", "results", "shoutouts", "grabs", "reminders", "dinner", "townNews", "countdown", "tomorrow", "history", "bits", "goodbye"],
};
/** At most this many of each on any day (the owner, 2026-12-28: "1-2 jokes… 2 trivia questions max"); `other` is interviews, tales and challenges together. Bo's forecast isn't one of them. */
export const BIT_CAPS = { school: { joke: 1, trivia: 1, other: 1 }, dayOff: { joke: 2, trivia: 2, other: 2 } } as const;
const SCHOOL_BITS: readonly Bit[] = ["trivia", "challenge", "tale"];
const DAY_OFF_BITS: readonly Bit[] = ["challenge", "interview", "tale"];
/**
 * The day's shape: who opens and closes, and the silly bits in their order.
 * Every show has a joke. A school day has one more, a day off three: a
 * question, one other, and last a second joke or a second question by turns.
 */
export function newsFormat(kind: "school" | "dayOff", day: number): { lead: "host" | "cohost"; bits: readonly Bit[] } {
  const lead = day % 2 ? "cohost" : "host";
  if (kind === "school") {
    const other = SCHOOL_BITS[day % 3]!;
    return { lead, bits: day % 4 < 2 ? ["joke", other] : [other, "joke"] };
  }
  const three: Bit[] = ["joke", "trivia", DAY_OFF_BITS[day % 3]!];
  const first = Math.floor(day / 3) % 3;
  return { lead, bits: [...three.slice(first), ...three.slice(0, first), day % 2 ? "trivia" : "joke"] };
}

/** Who says it, and a quiet moment before it. */
type Say = readonly [ShowRole, string, number?];
/** Before a punchline, and before a trivia answer (long enough to shout one). */
const PUNCHLINE_MS = 900;
const ANSWER_MS = 4_000;
/** While the kitchen does the challenge. */
const CHALLENGE_MS = 7_000;

const HELLOS: readonly string[] = [
  "And I'm Big Walt, with a warm mug and a cold nose. Let's see the news!",
  "Big Walt here. I've had my oatmeal, and I'm ready for the big stories.",
  "I'm Big Walt. My tie is straight and my toast is buttered. Let's go!",
  "Big Walt here. They say the news never sleeps. I sure did!",
  "I'm Big Walt, and I read every page while my waffles were toasting.",
  "Big Walt here, in my lucky news socks. One is blue. One is not.",
  "I'm Big Walt. I polished this desk twice, so today had better be good.",
  "Big Walt here, wide awake, mostly. Tell us what you've got, Penny!",
];

/** Days off: no hurry. */
const SLOW_HELLOS: readonly string[] = [
  "Big Walt here, and I'm still in my slippers. Nobody tell the boss.",
  "I'm Big Walt. I slept in, I stretched, and I had two waffles. What a morning!",
  "Big Walt here. I'm reading the news slowly today, the way it was meant to be read.",
  "I'm Big Walt. No rush today, folks. Pull up a chair and a bowl of cereal.",
  "Big Walt here, with a blanket on my lap and a big mug of cocoa.",
];

/** Penny's hello on the days Big Walt opens. */
const PENNY_HELLOS: readonly string[] = [
  "And I'm Penny Playbook. My pencil is sharp and my cocoa is hot. Let's do this!",
  "Penny Playbook here. I've already checked every story twice, and they're good ones!",
  "I'm Penny Playbook, and I ran all the way to this desk. Let's see the news!",
  "Penny Playbook here, with a stack of papers and a very big smile.",
  "And I'm Penny Playbook. I heard a rumor that today is going to be a good one!",
];

const SKY: Readonly<Record<NonNullable<NewsFacts["weather"]>["sky"], readonly string[]>> = {
  sun: ["Plenty of sunshine today", "Look for sunny skies today", "It's a sunny one today"],
  partly: ["A bit of sun and a few clouds today", "Sun and clouds are sharing the sky today"],
  cloud: ["Look for clouds today", "It's a cloudy one today", "The clouds have the day shift"],
  fog: ["It's a foggy one today", "Look for fog today"],
  rain: ["Rain is on the way today", "Look for rain today"],
  snow: ["Snow is on the way today", "Look for snow today"],
  storm: ["Look for thunderstorms today", "Thunderstorms are in the forecast today"],
};
const MAYBE = { rain: "There's a small chance of rain today", snow: "There's a small chance of snow today", storm: "There's a small chance of a thunderstorm today" } as const;

const PREDICTION_LEADS: readonly string[] = ["And now, Bo's weather prediction! Bo?", "Bo, what does your forecast say?", "It's time for Bo's world famous forecast!", "Over to Bo at the weather desk. Bo?"];

const SCHOOL_LEADS: readonly string[] = ["Now, today's family headlines!", "Here's what's on during the day!", "To the family calendar we go!", "Hold on to your cereal, here come the family headlines!"];
const AFTER_SCHOOL_LEADS: readonly string[] = ["And when that last bell rings, here's what's next!", "Now the after-school report!", "School's out, and the action begins!"];
const DAY_OFF_LEADS: readonly string[] = ["Now for the biggest story of all: your day!", "Let's stroll over to the family calendar.", "Here's what's happening today, whenever you're ready.", "And now, the stories you'll be living today!"];
const TONIGHT_LEADS: readonly string[] = ["Now, a look at tonight!", "And this evening?", "Tonight on the family calendar!"];
const BUS: readonly string[] = ["Bus watch! {name}, at {time}. Shoes on, zippers up!", "On your marks! {name}, at {time}. Let's be ready early!", "Traffic report from the front door: {name}, at {time}!"];
const REMINDERS: readonly string[] = ["Don't forget, {who}: {title}!", "A note for {who}: {title}."];
const BACKPACK: readonly string[] = ["Backpack check! {who}: {title}.", "Don't forget, {who}: {title}!", "A note for {who}: {title}."];
const EVENT_TIMED: readonly string[] = ["{who}: {title}, at {time}.", "Mark it down, {name}: {title}, at {time}.", "At {time} for {whom}: {title}!"];
const EVENT_ALL_DAY: readonly string[] = ["{who}: {title}, and it's all day.", "All day today for {whom}: {title}!"];
/** A kid's own game, after or before its own line. */
const GAME_DAY: readonly string[] = ["It's game day! {line} Go get them!", "Big game alert! {line} The whole newsroom is cheering!"];
const KID_GAME = /(?<!\p{L})(?:games?|match|meet|tournament|scrimmage|vs)(?!\p{L})(?! night)/iu;
const NOT_KID_GAME = /(?:board|video|card|family) games?|game (?:night|day)/iu;
const OPEN_TIMED: readonly string[] = ["At {time}: {title}!", "On the calendar at {time}: {title}.", "Set your clocks for {time}: {title}!"];
const OPEN_ALL_DAY: readonly string[] = ["All day today: {title}!", "And on the calendar all day: {title}."];

const CLEAR: readonly string[] = [
  "The rest of today is wide open on the family calendar. That's a headline too!",
  "Our reporters looked high and low. Nothing else is on the family calendar today!",
];
const CLEAR_REPLY: readonly string[] = ["A wide open day? Penny, that's the best news I've read all week.", "I know just what to do with that: a blanket, a book, and a second breakfast."];
/** True whatever is on the calendar: something is there that the news doesn't read out. */
const SOME: readonly string[] = ["No family headlines from this desk today. The Calendar page always has the full list!"];
/** The calendar isn't loaded, connected or whole: never "nothing on". */
const UNKNOWN: readonly string[] = ["Our calendar desk is still sorting its papers, so check the Calendar page for today's plans."];

/** Some are said and some aren't: never which, or how many. */
const MORE: readonly string[] = ["That's not everything! The Calendar page has the full list.", "And there's more! The Calendar page has the full list.", "For the rest of today's plans, check the Calendar page!"];

const DINNER: readonly string[] = ["Food news! On the dinner menu tonight: {meal}. I already have my fork!", "This just in to my tummy: {meal} for dinner!", "Dinner report: {meal}! I'll be early. Very early.", "Breaking food news! For dinner tonight: {meal}!"];
const BREAKFAST: readonly string[] = ["Breakfast bulletin: {meal}! Save me a plate!", "I smell a story! On the breakfast menu: {meal}!"];
const COUNTDOWN: readonly string[] = ["Countdown clock! {name}: {days} to go!", "Get your calendars out! {name}: only {days} to go!", "And on the big countdown: {name}, {days} to go!"];
const GAME: readonly string[] = ["Sports desk! The {team} play {when}. Get your loudest voices ready!", "Over at the sports desk, the {team} play {when}. Let's go, {team}!"];
const HEADLINE: readonly string[] = ["From the ESPN sports wire: {headline}.", "And from the ESPN sports page: {headline}."];

/** A kid's own result, sent in by a parent or the assistant. A loss is never called one: it gets the kindest line. */
const RESULT_LEADS: readonly string[] = ["Drumroll, please! It's highlight time for {kid}!", "First, the biggest sports story in town, and it's about {kid}!", "We begin with a highlight, starring our very own {kid}!"];
const RESULT_CHEERS: Readonly<Record<"win" | "loss" | "tie" | "none", readonly string[]>> = {
  win: ["Way to go, {kid}! The whole newsroom is on its feet!", "Hooray for {kid}! I'm throwing confetti. It's cereal, but still!", "{kid}, can I have your autograph? I brought my own crayon!"],
  loss: ["{kid}, you played hard, and we're so proud of you. High five from the whole team!", "Heads up high, {kid}! Trying your best is what makes a star, and you're one of ours.", "I love how you never quit, {kid}. I want to be on your team!"],
  tie: ["What a battle! Great work, {kid}!", "Nobody could beat {kid} today! High five from the whole team!"],
  none: ["Great work, {kid}! We're your biggest fans!", "Three cheers for {kid}! Hip hip hooray!"],
};
const SCHOOL_NEWS_LEADS: readonly string[] = ["Now, a report from the school desk!", "Fresh from the hallways, it's school news!"];
const TOWN_LEADS: readonly string[] = ["And around town!", "Here's the local report!"];
const JOKE_LEADS: readonly string[] = ["Joke of the day time! Take it away, Bo.", "It's time for the joke of the day. Everybody brace yourselves.", "Bo has the joke of the day. I'm so sorry, everyone.", "And now, our most serious segment: the joke of the day!"];
const MORE_JOKES: readonly string[] = ["Wait, wait! I have one more!", "Extra joke! It was in my other pocket!", "Bonus joke, because I love you all!"];
const TALE_LEADS: readonly string[] = ["It's story time with Big Walt! Is this one true, Walt?", "Everybody get comfy. Big Walt has a story.", "And now, a completely unchecked report from Big Walt."];
const CHALLENGE_LEADS: readonly string[] = ["It's the kitchen challenge!", "Everybody up for the kitchen challenge!"];
const CHALLENGE_DONE: readonly string[] = ["Wow! I give that a ten, and I only have numbers up to nine!", "Did you see that? Somebody call the record book!", "Amazing! I tried it, too, and now I'm stuck in my helmet!", "Yes! That was the best one in kitchen history!"];
const TRIVIA_LEADS: readonly string[] = ["Trivia time!", "Get your thinking caps on! It's trivia time.", "Here's the big trivia question."];
const MORE_TRIVIA: readonly string[] = ["Bonus trivia!", "One more question for the champions!", "Double or nothing trivia!"];

/** Cheers for each kid, one true thing at a time (NewsFacts.shoutouts). */
const SHOUTOUT_LEADS: readonly string[] = ["Shoutout time!", "And now, the shoutouts!", "It's time for today's shoutouts!"];
const MORE_SHOUTOUTS: readonly string[] = ["One more round of shoutouts!", "We have more cheering to do!"];
/** Claims nothing, so it's right for anyone. */
export const WARM: readonly string[] = [
  "{kid}, this whole newsroom is happy you're here!", "{kid}, we saved you a seat at the news desk!", "A big good morning wave to {kid}!", "{kid}, we think you're terrific!",
  "Three cheers for {kid}, just for being you!", "{kid}, you make this kitchen a brighter place!", "Hello to {kid}, one of our very favorite people!", "{kid}, a high five from all three of us!",
];
const ROUTINE = (morning: boolean) => (morning ? "morning routine" : "whole routine");
const CHORE_LEADS: readonly string[] = ["Help wanted!", "Now, the bonus chore report!", "Calling all helpers!"];

const GOODBYES: readonly string[] = [
  "That's the news from your very own network. I'm Penny Playbook. Take it away, Bo!",
  "And that's your family news. Be kind, be brave, and brush your teeth. Bo, the last word is yours!",
  "That's all from the news desk. Go have a great day, everybody! Bo, say goodbye!",
  "That's our show! Thanks for having us in your kitchen. Bo, wrap it up!",
];
/** Big Walt's, when he opened. */
const WALT_GOODBYES: readonly string[] = [
  "That's all the news that fits, folks. I'm Big Walt. Bo, take us out!",
  "And that's the news. Look after each other out there. Bo, the last word is yours!",
  "That's our show, everybody. I'm off to find a waffle. Bo, say goodbye!",
];
/** Bo's silly sign-off: always the last line, whatever else didn't fit. */
export const SIGN_OFFS: readonly string[] = [
  "This is Bo Biscuit, reporting live from under the table. I found a crumb!",
  "I'm Bo Biscuit, and I approve this breakfast!",
  "Bo Biscuit, signing off! Now, how do I get out of this chair?",
  "I'm Bo Biscuit. If you see my other shoe, call the news!",
  "Goodbye, kitchen! Goodbye, spoons! Goodbye, very handsome toaster!",
  "This is Bo Biscuit. Stay crunchy, everybody!",
  "I'm Bo Biscuit. High five a grown-up on your way out!",
  "Bo Biscuit, over and out! Wait, is it out and over?",
  "That's the news, and I'm still hungry! Bye, everybody!",
  "I'm Bo Biscuit. Remember, every day is cookie day if you believe!",
  "This is Bo Biscuit, waving with both hands! It's hard to eat a cookie like this!",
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

/** One piece of a segment. `need` is how soon it's given a place when there isn't room or time for everything (0 always). */
interface Piece { need: number; lines: readonly Say[]; /** The bit it uses up: the list, and how far along. */ used?: readonly [BitList, number]; /** One of today's events. */ event?: boolean; /** Only for fun: it goes before anything else does. */ silly?: boolean }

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

function eventLine(event: NewsEvent, pick: <T>(list: readonly T[]) => T): string {
  const names = event.family ? "the whole family" : joinWords(event.who);
  const words = { who: capital(names), whom: names, name: event.family ? "everybody" : names, title: event.title, time: event.time ?? "" };
  const has = hasLine(event);
  const line = has && event.time ? `${has} ${whenWords(event.time).replace(/^today /, "")}!` : null;
  if (event.who.length && event.time && KID_GAME.test(event.title) && !NOT_KID_GAME.test(event.title)) {
    return fill(pick(GAME_DAY), { line: line ?? fill(event.named ? "{title}, at {time}!" : "{who}: {title}, at {time}!", words) });
  }
  if (line) return line;
  if (!event.time && event.who.length && !event.named && ITS_DAY.test(event.title)) return `Today is ${event.title.toLowerCase()} for ${names}!`;
  return fill(pick(names && !event.named && !(event.family && /\bfamily\b/i.test(event.title)) ? (event.time ? EVENT_TIMED : EVENT_ALL_DAY) : event.time ? OPEN_TIMED : OPEN_ALL_DAY), words);
}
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
function shoutLine(kid: string, shout: Shout): string {
  switch (shout.kind) {
    case "goal": return `${kid} has enough stars for a big goal${shout.title ? `: ${shout.title}` : ""}! Way to go!`;
    case "toGo": return `${kid} is ${starWords(shout.stars)} away from a goal${shout.title ? `: ${shout.title}` : ""}! Keep shining!`;
    case "enough": return `${kid} has earned enough stars for a reward! Nice work!`;
    case "done": return `${kid} already finished the ${ROUTINE(shout.morning)} today! High five!`;
    case "streak": return `${kid} has finished the ${ROUTINE(shout.morning)} ${shout.times} times in a row! What a streak!`;
    case "grew": return `${kid}'s Invest money has grown by ${moneyWords(shout.cents)}! Hooray for being patient!`;
    case "give": return `${kid} has money set aside in the Give jar to help others. What a big heart!`;
  }
}
/**
 * Up to `rounds` rounds of shoutouts. A round is one line for every kid or
 * nothing, so nobody hears a brother's or a sister's name and not their own;
 * who goes first changes daily, and one round has as many different kinds of
 * news as it can, so two kids are seldom heard side by side on the same thing.
 */
function shoutRounds(kids: NewsFacts["shoutouts"], day: number, rounds: number): string[][] {
  if (kids.length === 0) return [];
  const order = [...kids.slice(day % kids.length), ...kids.slice(0, day % kids.length)].map(kid => ({ who: kid.who, left: [...kid.facts] }));
  let warm = day * 3;
  return Array.from({ length: rounds }, (_, round) => {
    // A second one only when it's news for at least half of them.
    if (round > 0 && order.filter(kid => kid.left.length > 0).length * 2 < order.length) return [];
    const used = new Map<Shout["kind"], number>();
    return order.map(kid => {
      const facts = kid.left.map((fact, i) => ({ fact, times: used.get(fact.kind) ?? 0, turn: (i + day) % kid.left.length })).sort((a, b) => a.times - b.times || a.turn - b.turn);
      const next = facts[0]?.fact;
      if (!next) return fill(WARM[warm++ % WARM.length]!, { kid: kid.who });
      kid.left.splice(kid.left.indexOf(next), 1);
      used.set(next.kind, (used.get(next.kind) ?? 0) + 1);
      return shoutLine(kid.who, next);
    });
  }).filter(lines => lines.length > 0);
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
  /** By the date, each list out of step with the others; the same all day. */
  const pick = (salt: number) => <T,>(list: readonly T[]): T => {
    const fine = facts.wakeName ? list.filter(entry => !saysName(JSON.stringify(entry), facts.wakeName)) : list;
    return (fine.length ? fine : list)[(day + salt * 7) % (fine.length || list.length)];
  };
  const piece = (need: number, ...lines: Say[]): Piece & { uses: (list: BitList, n: number) => Piece } => ({ need, lines, uses: (list, n) => ({ need, lines, used: [list, n], silly: list !== "forecast" }) });
  const school = facts.kind === "school";
  const { weather, schoolHours, alert } = facts;

  const weatherPieces: Piece[] = [];
  // Bo's prediction only with the real forecast right behind it, and never on a day with a warning.
  if (weather && !alert) {
    weatherPieces.push(piece(4, ["host", pick(21)(PREDICTION_LEADS)], ["rookie", PREDICTIONS[from.forecast % PREDICTIONS.length]], ["cohost", pick(3)(CORRECTIONS)]).uses("forecast", from.forecast));
  }
  if (school && schoolHours) {
    const { high, low, feels, wet, snowOnGround } = schoolHours;
    const range = high === low ? `about ${degrees(high)} degrees` : `${degrees(low)} to ${degrees(high)} degrees`;
    weatherPieces.push(piece(2, ["cohost", `During school hours: ${range}${wet ? `, with ${NAMED_SKY[wet.sky]} in the forecast from ${wet.from}` : ""}.`]));
    const cold = feels <= 32 ? `It could feel like ${degrees(feels)}, so hats and mittens, team!` : "";
    const gear = wet?.sky === "snow" || snowOnGround ? "Boots and snow pants, too!" : wet?.sky === "rain" ? "Pack a raincoat!" : "";
    if (cold || gear) weatherPieces.push(piece(3, ["host", cold && gear ? `${cold} ${gear}` : cold || gear.replace(", too", "")]));
  } else if (weather) {
    const { sky, maybe, high, low } = weather;
    weatherPieces.push(piece(2, ["cohost", `${maybe && sky in MAYBE ? MAYBE[sky as keyof typeof MAYBE] : pick(2)(SKY[sky])}, with a high of ${degrees(high)} and a low of ${degrees(low)}.${high <= 32 ? " Hats, mittens and coats if you're heading out!" : high >= 85 ? " Drink plenty of water, team!" : ""}`]));
    if (facts.wetFrom) weatherPieces.push(piece(3, ["host", `The ${NAMED_SKY[facts.wetFrom.sky]} should begin around ${facts.wetFrom.from}.`]));
    if (facts.snowOutside) weatherPieces.push(piece(4, ["host", "There's snow on the ground, so wear your boots to play outside!"]));
  }
  facts.recess.forEach((recess, i) => weatherPieces.push(piece(3, [i ? "cohost" : "host",
    `${i ? "And at" : "Recess report! At"} ${recess.time}${recess.who ? ` for ${joinWords(recess.who)}` : ""}: about ${degrees(recess.temp)} degrees${Math.abs(recess.feels - recess.temp) >= 5 ? `, feeling like ${degrees(recess.feels)}` : ""}, with ${NAMED_SKY[recess.sky]}.`])));
  const schoolPieces: Piece[] = [];
  if (facts.school?.kind === "off") {
    schoolPieces.push(piece(1, ["host", "School news! There is no school today!"]), { ...piece(9, ["rookie", pick(4)(["No school? I'm going to do a cartwheel! Okay, half a cartwheel.", "Woo hoo! I already have my pajamas on under my jersey!", "No school! My backpack gets to sleep in, too!"])]), silly: true });
  } else if (facts.school) {
    const { kind, delay, time, rotationDay } = facts.school;
    const which = rotationDay ? ` It's Day ${rotationDay}.` : "";
    if (kind === "late") schoolPieces.push(piece(1, ["host", `School news! There's a late start today${delay ? `, ${delay} later than usual` : time ? `. School starts at ${time}` : ""}.${which}`]));
    else if (kind === "early") schoolPieces.push(piece(1, ["host", `School news! There's an early release today${time ? `, at ${time}` : ""}.${which}`]));
    else schoolPieces.push(piece(1, ["host", `School report! School is on today.${which}`]));
  } else if (facts.kind === "weekend") {
    schoolPieces.push({ ...piece(9, ["host", pick(5)(date.getUTCDay() === 6 ? ["It's the weekend, and the whole newsroom is in slippers!", "It's Saturday, the day alarm clocks take a nap!"] : ["It's Sunday, the comfiest day of the week!", "Happy Sunday! The whole newsroom is in slippers!"])]), silly: true });
  }

  facts.schoolAhead.forEach((ahead, i) => schoolPieces.push(piece(3, [i ? "host" : "cohost",
    `${i ? "Also on the school calendar" : "Mark your calendars"}: ${ahead.kind === "off" ? "there's no school" : ahead.kind === "late" ? "school has a late start" : "school lets out early"} ${ahead.day}!`])));
  if (facts.schoolBack) schoolPieces.push(piece(3, ["host", `On the school calendar, school is back ${facts.schoolBack}.`]));

  // The day in order, split where it helps; each part's lead goes with its first event.
  const events = facts.today.slice(0, TODAY_MAX);
  const block = (list: NewsEvent[], leads: readonly string[], salt: number): Piece[] => list.map((event, i) => {
    const line: Say = [(i + salt + flip) % 2 ? "host" : "cohost", eventLine(event, pick(salt + i))];
    return { ...(i === 0 ? piece(2, [lead, pick(salt)(leads)], line) : piece(2, line)), event: true };
  });
  const at = (event: NewsEvent) => event.minutes ?? 0;
  const today = block(events.filter(event => at(event) < (school ? AFTER_SCHOOL_MIN : TONIGHT_MIN)), school ? SCHOOL_LEADS : DAY_OFF_LEADS, 6);
  const afterSchool = school ? block(events.filter(event => at(event) >= AFTER_SCHOOL_MIN && at(event) < TONIGHT_MIN), AFTER_SCHOOL_LEADS, 10) : [];
  const tonight = block(events.filter(event => at(event) >= TONIGHT_MIN), TONIGHT_LEADS, 14);
  if (facts.today.length > TODAY_MAX || facts.moreToday) tonight.push(piece(1, ["host", pick(38)(MORE)]));
  if (events.length === 0) {
    today.push(facts.calendar === "clear" ? piece(2, ["host", pick(6)(CLEAR)], ["cohost", pick(7)(CLEAR_REPLY)]) : piece(3, ["host", pick(6)(facts.calendar === "some" ? SOME : UNKNOWN)]));
  }

  const entry = <T,>(list: readonly T[], n: number, stride = 1): T => list[(n * stride) % list.length];
  /** The next one from `n` that doesn't have the wake name in it. */
  const fine = <T,>(list: readonly T[], n: number, stride = 1): number => {
    for (let i = n; facts.wakeName && i < n + list.length; i++) if (!saysName(JSON.stringify(entry(list, i, stride)), facts.wakeName)) return i;
    return n;
  };
  // `i` is 1 for an encore: the list's next entry.
  // Never the one asking, and the encore's question gets another one.
  const thinking = (i: number): Say => {
    const first = pick(25)(THINKING.filter(([role]) => role !== lead));
    return i ? pick(26)(THINKING.filter(line => line[0] !== second && line[1] !== first[1])) : first;
  };
  const bit: Record<Bit, (i: number, need: number) => Piece> = {
    joke: (i, need) => {
      // Neighbours in the list are often about the same animal: walk it in long steps.
      const n = fine(JOKES, from.joke + i, 62);
      const [setup, punchline] = entry(JOKES, n, 62);
      const opening: Say[] = i ? [["rookie", `${pick(22)(MORE_JOKES)} ${setup}`]] : [[lead, pick(22)(JOKE_LEADS)], ["rookie", setup]];
      return piece(need, ...opening, ["rookie", punchline, PUNCHLINE_MS], pick(23 + i)(GROANS)).uses("joke", n);
    },
    trivia: (i, need) => {
      const n = fine(TRIVIA, from.trivia + i, Math.floor(TRIVIA.length / 2));
      // Half a list on each time: one show's two questions are never on the same subject.
      const [question, answer] = entry(TRIVIA, n, Math.floor(TRIVIA.length / 2));
      const asks = i ? second : lead;
      return piece(need, [asks, `${pick(24)(i ? MORE_TRIVIA : TRIVIA_LEADS)} ${question}`], thinking(i), [asks, `The answer? ${answer}`, ANSWER_MS]).uses("trivia", n);
    },
    interview: (i, need) => {
      const n = fine(INTERVIEWS, from.interview + i);
      return piece(need, ...entry(INTERVIEWS, n)).uses("interview", n);
    },
    tale: (i, need) => {
      const n = fine(TALES, from.tale + i);
      return piece(need, ["host", i ? "Walt, one more story before we go?" : pick(27)(TALE_LEADS)], ...entry(TALES, n).map(text => ["cohost", text] as const)).uses("tale", n);
    },
    challenge: (i, need) => {
      const n = fine(CHALLENGES, from.challenge + i);
      return piece(need, [second, `${pick(28)(CHALLENGE_LEADS)} ${entry(CHALLENGES, n)}`], ["rookie", pick(29)(CHALLENGE_DONE), CHALLENGE_MS]).uses("challenge", n);
    },
  };
  // Too much on to say it all: nothing silly but the one joke, which is always there.
  const crowded = facts.today.length > TODAY_MAX;
  const fun = bits.flatMap((kind, i) => {
    const again = bits.slice(0, i).filter(other => other === kind).length;
    return kind === "joke" && !again ? [bit.joke(0, 0)] : crowded ? [] : [bit[kind](again, again ? 11 : 10)];
  });
  const kindOfDay = school ? "school" : "dayOff";

  // What a parent or the assistant sent in (NewsFacts.items), each sentence a line of its own.
  const items = (kind: NewsItem["kind"], kid = false) => facts.items.filter(item => item.kind === kind && !!item.kid === kid);
  const told = (item: NewsItem, first: "host" | "cohost"): Say[] => item.text.map((text, i) => [i % 2 ? (first === "host" ? "cohost" : "host") : first, text] as const);
  const results = items("score", true).slice(0, 3).map((item, i) => {
    const words = { kid: item.kid! };
    return piece(3, [lead, fill(pick(30 + i)(RESULT_LEADS), words)], ...told(item, second), ["rookie", fill(pick(33 + i)(RESULT_CHEERS[item.outcome ?? "none"]), words)]);
  });
  const desk = (list: NewsItem[], leads: readonly string[], salt: number, need: number) => list.slice(0, 2).map((item, i) => (i ? piece(need + 1, ...told(item, second)) : piece(need, [lead, pick(salt)(leads)], ...told(item, second))));

  const tomorrow: Piece[] = [];
  if (facts.tomorrowSchool) tomorrow.push(piece(3, ["host", facts.tomorrowSchool === "off" ? "And here's a scoop: there's no school tomorrow!" : facts.tomorrowSchool === "late" ? "Heads up for tomorrow: school has a late start!" : "Heads up for tomorrow: school lets out early!"]));
  facts.tomorrow.slice(0, TOMORROW_MAX).forEach((event, i) => tomorrow.push(piece(SPECIAL.test(event.title) ? 4 : i ? 7 : 5, ["host", `${tomorrowLine(event, i > 0)}`])));
  if (facts.tomorrowWeather) {
    const { sky, maybe, high } = facts.tomorrowWeather;
    tomorrow.push(piece(4, ["cohost", `Tomorrow's weather: ${maybe ? "a small chance of " : ""}${NAMED_SKY[sky]}, with a high of ${degrees(high)}.${sky === "snow" && !maybe ? " Get those boots ready tonight!" : (sky === "rain" || sky === "storm") && !maybe ? " Find your raincoat tonight!" : high <= 32 ? " Another day for hats and mittens!" : ""}`]));
  }

  return {
    hello: [piece(0,
      [lead, `${networkLine(facts.familyName ?? undefined, "News") ?? "Live from your very own kitchen!"} It's the family news!`],
      [lead, `Good morning! It's ${DAY_NAMES[date.getUTCDay()]}, ${MONTHS[date.getUTCMonth()]} ${ordinal(date.getUTCDate())}. I'm ${lead === "host" ? "Penny Playbook" : "Big Walt"}.`],
      [second, pick(1)(lead === "cohost" ? PENNY_HELLOS : facts.kind === "weekend" || facts.kind === "noSchool" ? SLOW_HELLOS : HELLOS)])],
    // First, and plainly.
    alert: alert ? [piece(1, [lead, `First, a weather alert. ${alert.event}${alert.until ? `, ${alert.until}` : ""}. Grown-ups, please check the details.`])] : [],
    weather: weatherPieces,
    school: schoolPieces,
    leaving: facts.leaving.map((bus, i) => piece(1, [i ? "cohost" : "host", fill(pick(16 + i)(BUS), { name: bus.name, time: bus.time })])),
    reminders: facts.reminders.map((reminder, i) => piece(5, [i % 2 ? "host" : "cohost", fill(pick(18 + i)(school ? BACKPACK : REMINDERS), reminder)])),
    breakfast: school ? (facts.school?.breakfast ? [piece(4, ["rookie", `On the school breakfast menu: ${facts.school.breakfast}! May I please go to school?`])] : [])
      : facts.breakfast ? [piece(5, ["rookie", fill(pick(19)(BREAKFAST), { meal: facts.breakfast })])] : [],
    occasions: facts.occasions.slice(0, 3).map((occasion, i) => piece(1, [i % 2 ? "cohost" : "host", `${occasion.daysAway === 0 ? "Stand up and cheer!" : "Special bulletin!"} ${occasion.text}`])),
    today, afterSchool, tonight,
    dinner: facts.dinner ? [piece(6, ["rookie", fill(pick(8)(DINNER), { meal: facts.dinner })])] : [],
    results,
    schoolNews: desk(items("school"), SCHOOL_NEWS_LEADS, 36, 2),
    townNews: desk(items("local"), TOWN_LEADS, 37, 6),
    shoutouts: shoutRounds(facts.shoutouts, day, school ? 1 : 2).map((round, n) => piece(n ? 7 : 3, [lead, pick(40 + n)(n ? MORE_SHOUTOUTS : SHOUTOUT_LEADS)], ...round.map((line, i) => [i % 2 ? lead : second, line] as const))),
    grabs: grabLines(facts.grabs.slice(0, GRABS_MAX[kindOfDay]), pick(42)(CHORE_LEADS)).map((line, i) => piece(5 + i, [i % 2 ? "cohost" : "host", line])),
    history: facts.history ? [piece(8, [second, facts.history])] : [],
    bits: fun,
    sports: [
      ...(facts.game ? [piece(2, ["cohost", fill(pick(9)(GAME), { team: facts.game.team, when: whenWords(facts.game.time) })])] : []),
      ...[...items("score"), ...items("team")].slice(0, 2).map((item, i) => piece(4 + i, ...told(item, i ? "host" : "cohost"))),
      ...facts.headlines.slice(0, school ? 1 : 2).map((headline, i) => piece(7, [i ? "host" : "cohost", fill(HEADLINE[i], { headline })])),
    ],
    tomorrow,
    countdown: facts.countdowns.map(({ name, days }, i) => piece(i ? 8 : 7, [i ? "host" : "cohost", days === 0 ? `The big countdown says today is the day: ${name}!` : fill(pick(13 + i)(COUNTDOWN), { days: days === 1 ? "just one day" : `${days} days`, name })])),
    goodbye: [piece(0, [lead, pick(14)(lead === "host" ? GOODBYES : WALT_GOODBYES)], ["rookie", pick(15)(SIGN_OFFS)])],
  };
}

/** A minute old at most when it's tapped (useKioskNews.ts), and the two sounds. */
const NEWS_SPARE_MS = 60_000 + 5_600;

/**
 * The day's show, in its rundown's order. When it would be too long, or
 * wouldn't be over in `roomMs`, what's needed least goes first (Piece.need);
 * hello, one joke and goodbye always stay (there's time for them whenever the
 * show is on offer: NEWS_NEEDS_MS). `next` is where the lists of bits are up to
 * after it.
 */
export function newsShow(facts: NewsFacts, roomMs = Infinity, from = startingCursors(facts.date)): { lines: ShowLine[]; next: BitCursors } {
  const day = Math.floor(Date.parse(`${facts.date}T12:00:00Z`) / 86_400_000);
  const said = segments(facts, day, from);
  const kind = facts.kind === "school" ? "school" : "dayOff";
  const size = NEWS_SIZE[kind];
  const pieces = RUNDOWN[kind].flatMap(segment => said[segment])
    .map((piece, order) => ({ order, need: piece.need, used: piece.used, event: piece.event, silly: !!piece.silly && piece.need > 0, lines: piece.lines.filter(line => lineOk(line[1]) && !saysName(line[1], facts.wakeName)), all: piece.lines.length }))
    // Never half a piece (a riddle without its answer, a lead with no news): only the hello and the goodbye can lose a line.
    .filter(piece => piece.lines.length === piece.all || (piece.need === 0 && !piece.used));
  let lines = 0;
  let chars = 0;
  const whole = [...pieces].sort((a, b) => a.need - b.need || a.order - b.order).filter(piece => {
    const more = piece.lines.reduce((sum, line) => sum + line[1].length, 0);
    if (piece.need > 0 && (lines + piece.lines.length > size.lines || chars + more > size.chars)) return false;
    lines += piece.lines.length; chars += more;
    return true;
  });
  // Then what there's time for, by the player's own slow estimate of each line, so it never has to skip. Only ever
  // less of the whole show, so a later, shorter play says nothing new.
  let ms = NEWS_SPARE_MS;
  const fits = whole.filter(piece => {
    const more = piece.lines.reduce((sum, line) => sum + hypeStepMs({ text: line[1], pauseMs: line[2] }), 0);
    if (piece.need > 0 && ms + more > roomMs) return false;
    ms += more;
    return true;
  });
  // Anything real had to go: then nothing silly stays but the one joke.
  const chosen = pieces.every(piece => piece.silly || fits.includes(piece)) ? fits : fits.filter(piece => !piece.silly);
  // No room for all of today: the same show again, with a line that says where the rest is.
  if (!facts.moreToday && facts.today.length > chosen.filter(piece => piece.event).length) return newsShow({ ...facts, moreToday: true }, roomMs, from);
  const next = { ...from };
  for (const { used } of chosen) if (used) next[used[0]] = Math.max(next[used[0]], used[1] + 1);
  return { lines: chosen.sort((a, b) => a.order - b.order).flatMap(piece => piece.lines.map(([role, text, pauseMs]) => ({ role, text, ...(pauseMs ? { pauseMs } : {}) }))), next };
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
