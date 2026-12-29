import type { KioskSummary } from "../components/kiosk/kioskTypes.ts";
import type { KioskEvent } from "../components/kiosk/KioskCalendar.tsx";
import { alertUntil, activeWeatherAlerts } from "../components/kiosk/weatherAlerts.ts";
import { clockText } from "../components/kiosk/departureTimes.ts";
import { NO_SCHOOL, dayOffReason, isSchoolDay, saysDayOff, type DayOffReason, type KioskSchoolDay } from "../components/kiosk/kioskSchool.ts";
import { historyLine } from "./kioskNewsHistory.ts";
import { isOwnLine } from "./kioskOwnLines.ts";
import { NOT_ON, mealIsFood, onlyKnownWords, privateReason, sentencePrivateReason, sportOnly } from "./kioskNewsPrivacy.ts";
import type { BreakPlace } from "./kioskNewsDaysOff.ts";
import { LINKISH, listenedForWord, plainText, tidyText } from "./showWords.ts";

// ── What the family news knows (lib/kioskNewsShow.ts says it) ───────────────
//
// Only what this wall screen already has: the summary it shows and the sports
// headlines the School morning view shows. Nothing is guessed: a fact that
// isn't there, isn't loaded or isn't plain words is simply missing, and the
// show says less. Everything a person or a stranger's invitation wrote (event
// titles, meals, countdowns, names) is untrusted: `sayable` below, then
// OpenAI's moderation when the server makes the line (a flagged line is
// skipped and the show goes on).
//
// Pure (types only from the components), so test/kiosk-news.test.mjs runs it.

/** One line of the show at most (the same as a supplied pregame show's). */
export const NEWS_LINE_CHARS = 180;
/** A title or a meal longer than this isn't read out: cutting it could change what it says. */
const WORDS_MAX = 70;

/** A whole line the show may say: plain words, short, ending like a sentence, nothing the wake listener acts on, never one of Homie's own fixed replies. */
export function lineOk(text: string): boolean {
  return text === tidyText(text) && text.length <= NEWS_LINE_CHARS && plainText(text) && !LINKISH.test(text) && /\p{L}/u.test(text)
    && /[.!?]["')]*$/.test(text) && !listenedForWord(text) && !isOwnLine(text);
}

const EMOJI = /(?:\p{Extended_Pictographic}|[\u{1F1E6}-\u{1F1FF}])(?:\uFE0F|\u200D|\p{Extended_Pictographic}|[\u{1F3FB}-\u{1F3FF}]|[\u{1F1E6}-\u{1F1FF}])*/gu;

/** Someone else's words as they can go in the middle of a line, or null: no emoji, notes in brackets or end marks; refused whole when it isn't plain, is long, or has a word the wake listener acts on. */
export function sayable(value: unknown, max = WORDS_MAX): string | null {
  if (typeof value !== "string" || value.length > 300) return null;
  const text = tidyText(value.replace(EMOJI, " "))
    .replace(/\([^()]*\)/g, " ").replace(/\s*[|/]\s*/g, ", ").replace(/\bw\/\s*/gi, "with ").replace(/\s@\s*/g, " at ")
    .replace(/\s*[-–—,:]\s*(?:home|away)\s*$/i, "")
    .replace(/\s+/g, " ").replace(/^[\s,.;:!?–—-]+|[\s,.;:!?–—-]+$/g, "");
  if (text.length < 2 || text.length > max || !plainText(text) || LINKISH.test(text) || !/\p{L}{2}/u.test(text) || listenedForWord(text)) return null;
  return text;
}

/** A first name in plain letters, or null. */
function firstName(name: string): string | null {
  const first = name.normalize("NFKC").trim().split(/\s+/)[0] ?? "";
  return /^\p{L}[\p{L}'’-]{0,23}$/u.test(first) && plainText(first.replace(/’/g, "'")) && !listenedForWord(first) ? first.replace(/’/g, "'") : null;
}

/** "Mia", "Mia and Leo", "Mia, Leo and Ana". */
export function joinWords(words: readonly string[]): string {
  return words.length <= 1 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

export interface NewsEvent {
  title: string;
  /** Kids' first names; empty with `family` false: it doesn't say whose. */
  who: string[];
  family: boolean;
  /** The title already says whose ("Pick up Mia from swim"). */
  named: boolean;
  /** "5:30 PM", or null all day. */
  time: string | null;
  /** When it starts, minutes since midnight; null all day. */
  minutes: number | null;
  /** Set only when the whole title is "Mia's birthday" or "Mia's birthday party": whose, in lower case. */
  birthday?: BirthdayTitle;
}
interface BirthdayTitle { of: string; party: boolean }

/** Family events read out for one day, and occasions in the bulletin, at most (lib/kioskNewsShow.ts): what's past that covers for nothing. */
export const TODAY_MAX = 12;
export const TOMORROW_MAX = 3;
export const OCCASIONS_MAX = 3;

/** What the calendar can honestly say about a day: "unknown" while it isn't loaded, isn't connected or a calendar failed. */
export type CalendarWord = "events" | "clear" | "some" | "unknown";

export type Sky = "sun" | "partly" | "cloud" | "fog" | "rain" | "snow" | "storm";

/**
 * One true thing to cheer a kid for: stars earned in the last week, a goal reached, stars still to go, enough
 * for a reward, a routine done today, a routine finished several times in a
 * row, Invest money that has grown, money in the Give jar. Never a balance.
 */
export type Shout =
  | { kind: "earned"; stars: number }
  | { kind: "goal"; title: string | null } | { kind: "toGo"; stars: number; title: string | null } | { kind: "enough" }
  | { kind: "done"; morning: boolean } | { kind: "streak"; times: number; morning: boolean }
  | { kind: "grew"; cents: number } | { kind: "give" };

/** One thing a parent or the assistant sent in for today (api-server lib/newsItems.ts): its own sentences, and whose result it is. */
export interface NewsItem { kind: "score" | "school" | "local" | "team"; text: string[]; kid: string | null; outcome: "win" | "loss" | "tie" | null }
const ITEM_KINDS: readonly NewsItem["kind"][] = ["score", "school", "local", "team"];

export interface NewsFacts {
  /** The screen's day, "2027-01-11". */
  date: string;
  /** Which rundown: a school day, a weekday known to have no school, a weekend, or a weekday nothing says either way about (summer, no school calendar, every kid staying home). */
  kind: "school" | "noSchool" | "weekend" | "plain";
  familyName: string | null;
  today: NewsEvent[];
  tomorrow: NewsEvent[];
  /** Some of today's family events are said and at least one isn't: the show points to the Calendar page. */
  moreToday: boolean;
  /** Today: "clear" only when every calendar loaded and nothing at all is left on it; "some" when there's something the news leaves out. */
  calendar: CalendarWord;
  alert: { event: string; until: string } | null;
  weather: { sky: Sky; maybe: boolean; high: number; low: number } | null;
  /** School days: 8 AM to 3 PM. `wet`: what falls in those hours, from when. */
  schoolHours: { high: number; low: number; feels: number; wet: { sky: Sky; from: string } | null; snowOnGround: boolean } | null;
  school: { kind: "day" | "off" | "late" | "early"; delay: string | null; time: string | null; rotationDay: number | null; breakfast: string | null } | null;
  /**
   * A day without school that isn't just a weekend (a weekend beside one counts): why, when something says so
   * ("long" is a weekend beside a single day off), and where in the run of days off it is, null when that isn't known.
   */
  dayOff: { reason: DayOffReason | "long" | null; place: BreakPlace | null } | null;
  /** Birthdays, the anniversary and holidays, today then tomorrow, as the server worded them. */
  occasions: Array<{ text: string; daysAway: number; birthday: string | null }>;
  /** The morning's departures still ahead, soonest first (at most 2). */
  leaving: Array<{ name: string; time: string }>;
  /** Kids' own reminders for today, not done yet. */
  reminders: Array<{ who: string; title: string }>;
  /** Planned breakfast (days without school) and dinner. */
  breakfast: string | null;
  dinner: string | null;
  countdowns: Array<{ name: string; days: number }>;
  game: { team: string; time: string } | null;
  headlines: string[];
  /** Checked when saved, when sent to this screen and again here; one that isn't quite right is left out whole. */
  items: NewsItem[];
  /** School days: each recess time still ahead of an early release, soonest first (at most 2). `who` is null for everyone. */
  recess: Array<{ time: string; who: string[] | null; temp: number; feels: number; sky: Sky }>;
  /** Days without school hours: when rain or snow that's really expected begins, still ahead; and snow lying outside. */
  wetFrom: { sky: Sky; from: string } | null;
  snowOutside: boolean;
  /** From the school calendar: the next day off, late start and early release after tomorrow, soonest first (at most 2), when it's within three days, or within a week on a Monday: not every morning for two weeks. */
  schoolAhead: Array<{ kind: "off" | "late" | "early"; day: string }>;
  /** A day off or a weekend: when school is back ("tomorrow", "on Monday"). Said at the start of a break and on an ordinary Sunday. */
  schoolBack: string | null;
  /** Every kid, oldest first, with what there is to cheer for ([] = nothing: a warm line that claims nothing). Never says why it's empty. */
  shoutouts: Array<{ who: string; facts: Shout[] }>;
  /** Bonus chores with a spot left; `title` null when it isn't plain chore words. Never who took one, or money. */
  grabs: Array<{ title: string | null; stars: number }>;
  /** Today in history (lib/kioskNewsHistory.ts), a whole line. */
  history: string | null;
  tomorrowSchool: "off" | "late" | "early" | null;
  tomorrowWeather: { sky: Sky; maybe: boolean; high: number } | null;
  /** The name this screen listens for: no line may say it (lib/kioskWakeName.ts). */
  wakeName: string | null;
}

export interface NewsInput {
  summary: Pick<KioskSummary, "today" | "familyName" | "calendar" | "weather" | "weatherAlerts" | "school" | "schoolMorning" | "kids" | "meals" | "countdowns" | "occasions" | "game" | "routineDay" | "points" | "upForGrabs" | "homeToday"> & { departures?: ReadonlyArray<{ name: string; time: string }>; reminders?: ReadonlyArray<{ title: string; personName: string | null; doneToday: boolean }> };
  now: Date;
  /** This screen's isSchoolDay for today. */
  schoolDay: boolean;
  /** Every school kid is staying home today: nothing about school (and never why). */
  everyoneHome?: boolean;
  headlines?: ReadonlyArray<{ headline: string }>;
  items?: readonly unknown[];
  /** Kids' routines today, as Kids → Routines has them (GET /api/kiosk/routines). */
  routines?: ReadonlyArray<{ kidName: string; startsAt: string; streak: number; finished: boolean }>;
  /** Stars each kid earned in the last seven days (GET /api/kiosk/news). */
  stars?: readonly unknown[];
  /** The kids of GET /api/kiosk/money. */
  money?: readonly unknown[];
  wakeName?: string | null;
}

const two = (n: number) => String(n).padStart(2, "0");
const localDate = (date: Date) => `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
function addDay(date: string, days = 1): string {
  const next = new Date(`${date}T12:00:00Z`);
  next.setUTCDate(next.getUTCDate() + days);
  return next.toISOString().slice(0, 10);
}
/** "5:30 PM", "4 PM", "noon". */
function timeWords(date: Date): string {
  if (date.getHours() === 12 && date.getMinutes() === 0) return "noon";
  return `${clockText(`${two(date.getHours())}:${two(date.getMinutes())}`).replace(":00", "")} ${date.getHours() < 12 ? "AM" : "PM"}`;
}
function clockWords(time: string | null | undefined): string | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time ?? "");
  return match ? timeWords(new Date(2000, 0, 1, Number(match[1]), Number(match[2]))) : null;
}

/** With nobody named on it, a title must plainly be a kid's thing. A dinner, a concert, a party or a trip nobody's named on may be the parents' own evening: left out. */
const KID_WORDS = /(?<!\p{L})(?:practice|games?|match|meet|tournament|tryouts?|scrimmage|hockey|soccer|basketball|baseball|softball|t-?ball|football|volleyball|lacrosse|wrestling|gymnastics|dance|ballet|swim(?:ming)?|skating|karate|taekwondo|piano|violin|choir|recital|rehearsal|lessons?|camps?|scouts?|school|field trip|picture day|library|book fair|science fair|kids|sleepover|playdate|play date|zoo|sunday school|youth group|sledding|spirit day|pajama day|movie night|game night)(?!\p{L})/iu;

type Person = { id: string; name: string };

/** The event as the news may say it, null when it's left out. */
export function newsEvent(event: KioskEvent, kids: readonly Person[], day: string): NewsEvent | null {
  // Only what the server sorted as the family's; one it didn't sort is left out too.
  if (event.kind !== "family" || NOT_ON.test(event.title)) return null;
  const names = kids.map(kid => kid.name.trim().split(/\s+/)[0]).filter(Boolean);
  const named = names.length ? new RegExp(`(?<!\\p{L})(?:${names.map(name => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})(?:['’]s)?(?!\\p{L})`, "giu") : null;
  // A kid called Will or Bill isn't a private word; everything else is judged as written, brackets and all.
  if (privateReason(named ? event.title.replace(named, " ") : event.title)) return null;
  if (event.calendar && privateReason(event.calendar) && event.calendar.length < 60) return null;
  const people = event.people ?? [];
  const family = people.some(person => person.id === "0" || person.id === "family");
  const forKids = people.filter(person => kids.some(kid => kid.id === person.id));
  // For grown-ups only: their own business.
  if (people.length > 0 && !family && forKids.length === 0) return null;
  if (people.length === 0 && !KID_WORDS.test(event.title)) return null;
  const who = family ? [] : [...new Set(forKids.map(person => firstName(person.name)))];
  if (who.includes(null)) return null;
  let title = sayable(event.title);
  if (!title) return null;
  const birthday = birthdayTitle(title);
  // Only words the news knows; for a kid's sport, what comes after "vs" or "at" is dropped instead.
  if (!onlyKnownWords(title, "event", kids.map(kid => kid.name))) {
    const plain = named ? title.replace(named, " ").replace(/^[\s:,–—-]+/, "").replace(/\s+/g, " ") : title;
    title = who.length > 0 && who.length === new Set(people.map(person => person.id)).size ? sportOnly(plain) : null;
    if (!title) return null;
    title = title[0]!.toUpperCase() + title.slice(1);
  }
  // "School play - Mia & Leo" says "School play" after their names.
  title = title.replace(/\s*[-–—:]\s*([\p{L}'’, &]+)$/u, (all, tail: string) => (tail.split(/\s*(?:,|&|\band\b)\s*/).every(name => (who as string[]).includes(name.trim())) ? "" : all));
  // "Mia's hockey", "Mia: Hockey", "Hockey - Mia" say "Hockey" after "Mia:".
  if (who.length === 1) {
    const name = who[0]!.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const without = title.replace(new RegExp(`^${name}(?:'s)?\\s*[-–—:,]?\\s+`, "iu"), "").replace(new RegExp(`\\s*[-–—:,]\\s*${name}$`, "iu"), "");
    if (/\p{L}{3}/u.test(without)) title = without[0].toUpperCase() + without.slice(1);
  }
  let time: string | null = null;
  let minutes: number | null = null;
  if (!event.allDay) {
    const start = new Date(event.start);
    if (!Number.isFinite(start.getTime()) || localDate(start) !== day) return null;
    time = timeWords(start);
    minutes = start.getHours() * 60 + start.getMinutes();
  }
  return { title, who: who as string[], family, named: who.some(name => new RegExp(`(?<!\\p{L})${name!}(?!\\p{L})`, "iu").test(title)), time, minutes, ...(birthday ? { birthday } : {}) };
}

/** On that day, still ahead (an all-day one counts all day). */
function onDay(event: KioskEvent, day: string, now: Date): boolean {
  if (event.allDay) return event.start <= day && day < (event.end && event.end > event.start ? event.end : addDay(event.start));
  const start = new Date(event.start);
  return localDate(start) === day && start.getTime() > now.getTime();
}

function dayEvents(input: NewsInput, day: string): { events: NewsEvent[]; leftOut: number; unsaid: number } {
  const kids = input.summary.kids ?? [];
  const game = input.summary.game?.teamShort;
  // Said by the sports desk, or already under way: not listed here, but the day isn't empty either.
  const teams = (event: KioskEvent) => !!game && event.title.toLowerCase().includes(game.toLowerCase()) && (event.people ?? []).every(person => !kids.some(kid => kid.id === person.id));
  const underWay = (event: KioskEvent) => !event.allDay && !!event.end && localDate(new Date(event.start)) === day && new Date(event.start) <= input.now && new Date(event.end) > input.now;
  const listed = input.summary.calendar.events.filter(event => onDay(event, day, input.now)
    // Said by the school report.
    && !(event.allDay && (NO_SCHOOL.test(event.title) || /^\s*day\s+[1-6]\s*$/i.test(event.title)))
    && !teams(event))
    .sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.start.localeCompare(b.start));
  const events: NewsEvent[] = [];
  let leftOut = input.summary.calendar.events.filter(event => (onDay(event, day, input.now) && teams(event)) || underWay(event)).length;
  // The family's own that the news doesn't say (a work event isn't missing from the family's news).
  let unsaid = 0;
  for (const raw of listed) {
    const event = newsEvent(raw, kids, day);
    if (!event) { leftOut++; if (raw.kind !== "work") unsaid++; continue; }
    // The same thing at the same time for another kid: said once, with everyone's names.
    const same = events.find(other => other.title.toLowerCase() === event.title.toLowerCase() && other.time === event.time && other.birthday?.of === event.birthday?.of);
    if (same) { same.family ||= event.family; same.who = same.family ? [] : [...new Set([...same.who, ...event.who])]; }
    else events.push(event);
  }
  return { events, leftOut, unsaid };
}

/** The server's own words ("Mia turns 8 tomorrow!"), without "turns", which the wake listener acts on. */
function occasionWords(text: string, daysAway: number): string {
  return tidyText(text).replace(/\bturns (?=\d)/, daysAway === 0 ? "is " : "will be ");
}

const PRECIPITATION = 40;
/** The weather codes the screen's own pictures use (KioskWeather.tsx), by day. */
function skyOf(code: number): Sky | null {
  return code <= 1 ? "sun" : code === 2 ? "partly" : code === 3 ? "cloud" : code === 45 || code === 48 ? "fog"
    : code >= 95 ? "storm" : (code >= 71 && code <= 77) || code === 85 || code === 86 ? "snow" : code >= 51 ? "rain" : null;
}
const isWet = (sky: Sky | null) => sky === "rain" || sky === "snow" || sky === "storm";

/** 8 AM to 3 PM today, only when every hour is there. */
function schoolHoursFact(weather: NewsInput["summary"]["weather"], today: string): NewsFacts["schoolHours"] {
  const hours = (weather?.hourly ?? []).filter(hour => hour.time.slice(0, 10) === today && Number(hour.time.slice(11, 13)) >= 8 && Number(hour.time.slice(11, 13)) <= 15);
  if (hours.length < 8 || hours.some(hour => ![hour.tempF, hour.feelsLikeF, hour.code].every(Number.isFinite))) return null;
  const wet = hours.find(hour => isWet(skyOf(hour.code)));
  return {
    high: Math.round(Math.max(...hours.map(hour => hour.tempF))), low: Math.round(Math.min(...hours.map(hour => hour.tempF))), feels: Math.round(Math.min(...hours.map(hour => hour.feelsLikeF))),
    wet: wet ? { sky: skyOf(wet.code)!, from: clockWords(wet.time.slice(11, 16))! } : null, snowOnGround: hours.some(hour => (hour.snowDepthIn ?? 0) >= 1),
  };
}

function weatherFact(weather: NewsInput["summary"]["weather"], today: string): NewsFacts["weather"] {
  if (!weather) return null;
  const day = weather.forecast?.find(entry => entry.date === today);
  // Today's own forecast, never the moment's sky dressed up as the day's.
  if (!day || ![day.highF, day.lowF, day.code].every(Number.isFinite)) return null;
  const sky = skyOf(day.code);
  if (!sky) return null;
  return { sky, maybe: isWet(sky) && !(day.rainChancePct >= PRECIPITATION), high: Math.round(day.highF), low: Math.round(day.lowF) };
}

const DELAY: Readonly<Record<number, string>> = { 60: "one hour", 90: "an hour and a half", 120: "two hours", 180: "three hours" };

function schoolFact(input: NewsInput): NewsFacts["school"] {
  const { school, routineDay, schoolMorning, today } = input.summary;
  const dow = new Date(`${today}T12:00:00Z`).getUTCDay();
  if (dow === 0 || dow === 6 || input.everyoneHome) return null;
  const day: KioskSchoolDay | undefined = school?.days?.find(entry => entry.date === today);
  const off = !input.schoolDay || routineDay?.schoolDay === false;
  if (off) return { kind: "off", delay: null, time: null, rotationDay: null, breakfast: null };
  const rotationDay = Number.isInteger(school?.rotationDay) && school!.rotationDay! >= 1 && school!.rotationDay! <= 6 ? school!.rotationDay! : null;
  // Without a school calendar or a rotation day nothing says school is in (a Tuesday in July looks the same).
  if (!school?.days && rotationDay === null) return null;
  const menu = schoolMorning?.breakfasts?.[0]?.items ?? school?.menuWeek?.flatMap(week => week.days).find(entry => entry.date === today)?.items ?? [];
  // One school's menu only: with several, it isn't everyone's breakfast.
  const oneMenu = (schoolMorning?.breakfasts?.length ?? 0) <= 1 && (school?.menuWeek?.length ?? 0) <= 1;
  const breakfast = oneMenu ? menu.map(item => (mealIsFood(item) ? sayable(item, 40) : null)).find(item => item !== null) ?? null : null;
  const kind = day?.kind === "late" || day?.kind === "early" ? day.kind : "day";
  return {
    kind, rotationDay, breakfast,
    delay: kind === "late" && day?.delayMinutes ? DELAY[day.delayMinutes] ?? `${day.delayMinutes} minutes` : null,
    time: kind === "day" ? null : clockWords(day?.time),
  };
}

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
/** "on Friday" within the week, else "on Friday, January 15". */
function onDate(date: string, today: string): string {
  const at = new Date(`${date}T12:00:00Z`);
  const near = date <= addDay(today, 6);
  return `on ${DAYS[at.getUTCDay()]}${near ? "" : `, ${MONTH_NAMES[at.getUTCMonth()]} ${at.getUTCDate()}`}`;
}
/** Only as far as the server's school calendar reaches. */
const SCHOOL_DAYS_AHEAD = 13;
/** In summer an empty school calendar looks like school every day. */
const inSchoolYear = (date: string) => date.slice(5) >= "09-08" || date.slice(5) <= "05-20";

function schoolAheadFact(input: NewsInput, kind: NewsFacts["kind"]): Pick<NewsFacts, "schoolAhead" | "schoolBack"> {
  const { school, today, calendar } = input.summary;
  if (!school?.days || input.everyoneHome || kind === "plain" || !inSchoolYear(today)) return { schoolAhead: [], schoolBack: null };
  const weekday = (date: string) => ![0, 6].includes(new Date(`${date}T12:00:00Z`).getUTCDay());
  const on = (date: string) => isSchoolDay(date, calendar.events, school);
  const ahead = Array.from({ length: SCHOOL_DAYS_AHEAD }, (_, i) => addDay(today, i + 1)).filter(date => weekday(date) && inSchoolYear(date));
  if (kind !== "school") {
    const back = ahead.find(on);
    return { schoolAhead: [], schoolBack: back ? (back === addDay(today) ? "tomorrow" : onDate(back, today)) : null };
  }
  // Tomorrow has its own line.
  const reach = addDay(today, new Date(`${today}T12:00:00Z`).getUTCDay() === 1 ? 7 : 3);
  const later = ahead.filter(date => date > addDay(today) && date <= reach);
  const off = weekday(addDay(today)) && !on(addDay(today)) ? undefined : later.find(date => !on(date));
  const changed = later.find(date => on(date) && school.days!.some(day => day.date === date && day.kind !== "off"));
  return {
    schoolAhead: [...(off ? [{ kind: "off" as const, date: off }] : []), ...(changed ? [{ kind: school.days.find(day => day.date === changed)!.kind, date: changed }] : [])]
      .sort((a, b) => a.date.localeCompare(b.date)).map(entry => ({ kind: entry.kind, day: onDate(entry.date, today) })),
    schoolBack: null,
  };
}

/** The longest run of days off looked at, either way. */
const BREAK_DAYS_MAX = 21;
const BREAKS: readonly string[] = ["winter", "spring", "summer", "break"];

function dayOffFact(input: NewsInput, kind: NewsFacts["kind"]): NewsFacts["dayOff"] {
  const { school, today, calendar } = input.summary;
  if ((kind !== "noSchool" && kind !== "weekend") || input.everyoneHome) return null;
  const weekday = (date: string) => ![0, 6].includes(new Date(`${date}T12:00:00Z`).getUTCDay());
  const off = (date: string) => !isSchoolDay(date, calendar.events, school) || (date === today && !input.schoolDay);
  const run = [today];
  for (let i = 0, date = addDay(today, -1); i < BREAK_DAYS_MAX && off(date); i++, date = addDay(date, -1)) run.unshift(date);
  const ahead = run.length;
  for (let i = 0, date = addDay(today); i < SCHOOL_DAYS_AHEAD && off(date); i++, date = addDay(date)) run.push(date);
  if (!run.some(date => date === today ? kind === "noSchool" : weekday(date))) return null;
  const why = (date: string): DayOffReason | null => {
    const known = school?.days?.find(day => day.date === date && day.kind === "off")?.reason;
    if (known) return known;
    for (const event of calendar.events) {
      if (event.allDay && saysDayOff(event.title) && event.start <= date && date < (event.end && event.end > event.start ? event.end : addDay(event.start))) {
        const reason = dayOffReason(event.title);
        if (reason) return reason;
      }
    }
    return null;
  };
  const mine = weekday(today) ? why(today) : null;
  const named = run.map(why).find(reason => reason !== null && BREAKS.includes(reason)) ?? null;
  // A break's own holiday, and its weekends, are the break; a teacher day or a snow day beside it isn't.
  const reason = mine === "teacher" || mine === "snow" ? mine : named ?? (weekday(today) ? mine : "long");
  // Without a school calendar only a named break says where it starts and ends.
  const placed = !!school?.days || named !== null;
  return { reason, place: !placed ? null : run.length === 1 ? "only" : ahead === 1 ? "first" : ahead === run.length ? "last" : "middle" };
}

/** The forecast for each recess, by the nearest hour (the School today card's rule). */
function recessFact(input: NewsInput): NewsFacts["recess"] {
  const { school, weather, today, homeToday } = input.summary;
  const release = school?.days?.find(day => day.date === today && day.kind === "early")?.time ?? null;
  const going = (input.summary.kids ?? []).filter(kid => !homeToday?.includes(kid.id)).map(kid => firstName(kid.name));
  const times = new Map<string, string[] | null>();
  const mine = (school?.kidRecesses ?? []).filter(kid => going.includes(firstName(kid.name)));
  for (const kid of mine) for (const time of kid.times) times.set(time, [...(times.get(time) ?? []), firstName(kid.name)!]);
  if ((school?.kidRecesses ?? []).length === 0 && school?.recess) times.set(school.recess.time, null);
  return [...times].filter(([time]) => clockWords(time) && (!release || time < release)).sort(([a], [b]) => a.localeCompare(b)).flatMap(([time, who]) => {
    const hour = Math.min(23, Number(time.slice(0, 2)) + (Number(time.slice(3)) >= 30 ? 1 : 0));
    const found = weather?.hourly?.find(entry => entry.time === `${today}T${two(hour)}:00`);
    const sky = found ? skyOf(found.code) : null;
    if (!found || !sky || ![found.tempF, found.feelsLikeF].every(Number.isFinite)) return [];
    return [{ time: clockWords(time)!.replace(/ [AP]M$/, ""), who: who && who.length < going.length ? who : null, temp: Math.round(found.tempF), feels: Math.round(found.feelsLikeF), sky }];
  }).slice(0, 2);
}

function outsideFact(input: NewsInput, weather: NewsFacts["weather"]): Pick<NewsFacts, "wetFrom" | "snowOutside"> {
  const { today } = input.summary;
  const hours = (input.summary.weather?.hourly ?? []).filter(hour => hour.time.slice(0, 10) === today);
  const now = input.now.getHours();
  const at = (hour: { time: string }) => Number(hour.time.slice(11, 13));
  const wet = hours.find(hour => at(hour) >= now && isWet(skyOf(hour.code)));
  return {
    // Only on a day that's really expected to be wet, and only while it's still ahead.
    wetFrom: weather && isWet(weather.sky) && !weather.maybe && wet && at(wet) > now ? { sky: skyOf(wet.code)!, from: clockWords(wet.time.slice(11, 16))! } : null,
    // On the ground already: snow that's only coming isn't "outside".
    snowOutside: (hours.find(hour => at(hour) >= now)?.snowDepthIn ?? 0) >= 1,
  };
}

const whole = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value);
/** What a parent typed as a chore, a reward or a goal, only when every word is on its list; no names, no numbers. */
function householdTitle(title: unknown, list: "chore" | "reward"): string | null {
  if (typeof title !== "string" || privateReason(title) || /\d/.test(title) || !onlyKnownWords(title.replace(EMOJI, " "), list, [])) return null;
  return sayable(title, 50);
}

/**
 * What there is to cheer each kid for, from what the wall screen already
 * shows: stars and goals (summary.points), routines, and Invest and Give (Kids
 * → Money), and the stars earned this past week. Each kid's own only, never
 * next to another's. A kid who owes anything has no goal, reward or money
 * facts, and nothing says so; stars earned are true either way.
 */
function shoutoutsFact(input: NewsInput): NewsFacts["shoutouts"] {
  const { points } = input.summary;
  const cheapest = (points?.rewards ?? []).map(reward => reward.cost).filter(cost => whole(cost) && cost > 0).sort((a, b) => a - b)[0];
  const seen = new Set<string>();
  return (input.summary.kids ?? []).flatMap(kid => {
    const who = firstName(kid.name);
    if (!who || seen.has(who)) return [];
    seen.add(who);
    const stars = points?.kids.find(entry => entry.memberId === kid.id);
    const money = (input.money ?? []).find(entry => (entry as { memberId?: unknown } | null)?.memberId === kid.id) as { toSplit?: unknown; spend?: unknown; give?: unknown; invest?: { growth?: unknown } } | undefined;
    const owes = [stars?.balance, money?.toSplit, money?.spend, money?.give].some(amount => typeof amount === "number" && amount < 0);
    const facts: Shout[] = [];
    const earned = ((input.stars ?? []).find(entry => (entry as { memberId?: unknown } | null)?.memberId === kid.id) as { earned?: unknown } | undefined)?.earned;
    if (whole(earned) && earned > 0) facts.push({ kind: "earned", stars: earned });
    // A waiting request holds its stars: neither "you did it" nor "to go" would be quite true.
    if (!owes && stars && !stars.waiting && whole(stars.available) && stars.available > 0) {
      if (stars.goal && whole(stars.goal.cost) && stars.goal.cost > 0) {
        const title = householdTitle(stars.goal.title, "reward");
        facts.push(stars.available >= stars.goal.cost ? { kind: "goal", title } : { kind: "toGo", stars: stars.goal.cost - stars.available, title });
      } else if (cheapest !== undefined && stars.available >= cheapest) facts.push({ kind: "enough" });
    }
    const routines = (input.routines ?? []).filter(routine => firstName(routine.kidName) === who);
    const finished = routines.find(routine => routine.finished === true);
    if (finished) facts.push({ kind: "done", morning: finished.startsAt < "12:00" });
    const streak = routines.filter(routine => whole(routine.streak) && routine.streak >= 2).sort((a, b) => b.streak - a.streak)[0];
    if (streak) facts.push({ kind: "streak", times: streak.streak, morning: streak.startsAt < "12:00" });
    if (!owes && whole(money?.invest?.growth) && money!.invest!.growth as number > 0) facts.push({ kind: "grew", cents: money!.invest!.growth as number });
    if (!owes && whole(money?.give) && (money!.give as number) > 0) facts.push({ kind: "give" });
    return [{ who, facts }];
  });
}

function grabsFact(input: NewsInput): NewsFacts["grabs"] {
  const kids = input.summary.kids ?? [];
  const open = (input.summary.upForGrabs ?? []).filter(chore => chore.spotsLeft > 0 && kids.some(kid => !chore.takenBy.includes(kid.id)))
    .map(chore => ({ title: householdTitle(chore.title, "chore"), stars: whole(chore.points) && chore.points > 0 ? chore.points : 0 }));
  return open.filter((chore, i) => chore.title === null || open.findIndex(other => other.title?.toLowerCase() === chore.title!.toLowerCase()) === i);
}

/** A headline that isn't for breakfast with kids: the private words (money, courts, injuries), and these. */
const GROWN_UP_NEWS = /(?<!\p{L})(?:suspen\p{L}*|ban|banned|dies?|dead|deadly|dying|coma|stroke|fatal\p{L}*|hospital\p{L}*|falls?|collaps\p{L}*|passes away|passed|late|memory|heart|ill|illness|bets?|odds|parlay|gambl\p{L}*|kill\p{L}*|shoot(?:ing)?|shot dead|gun|crash\p{L}*|assault\p{L}*|abus\p{L}*|charg\p{L}*|accus\p{L}*|alleg\p{L}*|scandal|drugs?|steroid\p{L}*|weed|alcohol|drunk|surger\p{L}*|torn|acl|out for|season-ending|fined?|feud|slams?|rips?|blasts?|hell|damn|sex\p{L}*|domestic|war|bomb\p{L}*|terror\p{L}*|mourn\p{L}*|tragic|tragedy)(?!\p{L})/iu;

/** …and it must be the kind a child follows: somebody played, won, scored or set a record. Contracts, coaches and trades are skipped. */
const KID_NEWS = /(?<!\p{L})(?:wins?|won|beats?|beating|victory|scor(?:e|es|ed|ing)|goals?|touchdowns?|dunks?|home runs?|hat trick|shutout|overtime|comeback|streak|record|playoffs?|championship|champions?|title|gold|medals?|all-stars?|buzzer-beater|undefeated)(?!\p{L})/iu;
const PUZZLING = /(?<!\p{L})(?:contract|extension|trad(?:e|es|ed)|sign(?:s|ed)|waive[sd]?|agent|agency|draft|coordinator|coach(?:es|ing)?|front office|owner(?:ship)?|expansion|sources?|reports?|analysis|power rankings?|takeaways|preview|fantasy|seed(?:ing)?|roster|cap|vs|mock|prospects?|portal|recruit\p{L}*|roe|cta|rbi|era)(?!\p{L})|[?:;$]/iu;

/** Whose birthday the title is, only when it says so and says nothing else: "Mia's 9th birthday", "Mia's birthday party". A party for Mia to go to, "Aunt Mia's birthday" and "Mia's birthday bowling" are something else. */
function birthdayTitle(title: string): BirthdayTitle | null {
  const found = /^([\p{L}'’-]+)['’]s\s+(?:\d+\p{L}*\s+)?birthday(\s+party)?$/iu.exec(title.trim());
  return found ? { of: found[1]!.replace(/’/g, "'").toLowerCase(), party: !!found[2] } : null;
}

// ── One thing, one segment (the owner, 2026-12-29: "Don't cover the same thing twice in one show") ──
//
// The same event can reach the news from several places: the calendar, a typed
// countdown, a reminder, the holidays list, something sent in. One is left out
// here only when everything it says is said by another that stays: the same
// thing, the same day, the same people, and the same time if it has one. When
// that isn't certain both are said: a missed event or a wrong time is worse
// than hearing something twice.

const SMALL_WORDS = new Set("a an and the of for to at in on with his her your my our their is be will it its day days today tomorrow tonight time family kids everyone s happy merry".split(" "));
function ownWords(text: string, names: readonly string[]): Set<string> {
  const people = new Set(names.map(name => name.toLowerCase()));
  return new Set((text.toLowerCase().replace(/['’]s\b/g, "").match(/[\p{L}\p{N}]+/gu) ?? []).filter(word => !SMALL_WORDS.has(word) && !people.has(word)).map(word => (word.length > 3 ? word.replace(/s$/, "") : word)));
}
/** Every word of `extra` is in `kept`, so it says nothing more. One word alone ("Hockey") isn't enough unless it's all either says. */
function repeats(extra: ReadonlySet<string>, kept: ReadonlySet<string>): boolean {
  return extra.size > 0 && (extra.size >= 2 || kept.size === 1) && [...extra].every(word => kept.has(word));
}
const sameNames = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every(name => b.includes(name));

/** What an item says beyond who, when and "there is": nothing it can be left out without. */
const ITEM_FILL = new Set(["has", "have", "there", "whole"]);
const CLOCK = /(?<![\p{L}\p{N}:])(\d{1,2}(?::\d{2})?)(?:\s*([ap])\.?m\b\.?)?(?![\p{L}\p{N}:])/giu;
/** Every time in the text is this one ("5:30 PM"), whatever else it says. */
function onlyAt(text: string, time: string | null): boolean {
  const [clock, half] = (time === "noon" ? "12 PM" : time ?? "").split(" ");
  return [...text.matchAll(CLOCK)].every(([, said, ap]) => said!.replace(/:00$/, "") === clock && (!ap || ap.toUpperCase() === half?.[0]));
}
type Change = "off" | "late" | "early";
const CHANGES: ReadonlyArray<readonly [Change, RegExp]> = [["off", /(?<!\p{L})no school(?!\p{L})/iu], ["late", /(?<!\p{L})late start(?!\p{L})/iu], ["early", /(?<!\p{L})early (?:release|dismissal)(?!\p{L})/iu]];
/** The one school change a text is about when that's all it says (who it's for, a time or a reason is more), else null. */
function plainChange(text: string): Change | null {
  const found = CHANGES.find(([, words]) => words.test(text));
  if (!found) return null;
  return [...ownWords(text.replace(found[1], " "), [])].every(word => word === "school" || ITEM_FILL.has(word)) ? found[0] : null;
}

function eachOnce(facts: NewsFacts): NewsFacts {
  const names = facts.shoutouts.map(kid => kid.who);
  const words = (text: string) => ownWords(text, names);
  const kidsIn = (text: string) => names.filter(name => new RegExp(`(?<!\\p{L})${name}(?!\\p{L})`, "iu").test(text));
  const dow = new Date(`${facts.date}T12:00:00Z`).getUTCDay();
  const DAY_WORDS = `today|tonight|tomorrow|yesterday|last night|this (?:morning|afternoon|evening)|${DAYS.join("|")}`;
  /** The text without its day words when it names this day and no other, else null: a day that isn't named isn't known. */
  const onlyOn = (text: string, days: number, minutes: number | null = null): string | null => {
    let named = false;
    const rest = text.replace(new RegExp(`(?<!\\p{L})(?:${DAY_WORDS})(?!\\p{L})`, "giu"), found => {
      const word = found.toLowerCase();
      const fits = word === DAYS[(dow + days) % 7]!.toLowerCase() || (days === 1 && word === "tomorrow") || (days === 0 && (word === "today"
        || (minutes !== null && (word === "this morning" ? minutes < 720 : word === "this afternoon" ? minutes >= 720 && minutes < 1020 : (word === "tonight" || word === "this evening") && minutes >= 1020))));
      named ||= fits;
      return fits ? " " : found;
    });
    return named && !new RegExp(`(?<!\\p{L})(?:${DAY_WORDS})(?!\\p{L})`, "iu").test(rest) ? rest : null;
  };

  // Birthdays and holidays: the bulletin says them, with the time of the birthday's own party when there is one.
  let { today: here, tomorrow: next } = facts;
  const parties = new Set<NewsEvent>();
  const occasions = facts.occasions.filter((entry, i, all) => all.findIndex(other => other.text === entry.text) === i).map((entry, i) => {
    const whose = entry.birthday?.toLowerCase();
    if (!whose || i >= OCCASIONS_MAX) return entry;
    const party = [...here, ...next].find(event => event.time && event.birthday?.party && event.birthday.of === whose && !parties.has(event)
      // Another Mia's party that only Leo goes to isn't this one's.
      && (event.family || event.who.length === 0 || event.who.some(name => name.toLowerCase() === whose)));
    if (!party) return entry;
    const day = next.includes(party) ? "tomorrow " : entry.daysAway === 0 ? "" : "today ";
    const text = `${entry.text} The party is ${day}at ${party.time}!`;
    if (!lineOk(text)) return entry;
    parties.add(party);
    return { ...entry, text };
  });
  const bulletin = occasions.slice(0, OCCASIONS_MAX);
  const saidBirthday = (birthday: BirthdayTitle | null | undefined, days: number) => !!birthday && !birthday.party && bulletin.some(entry => entry.daysAway === days && entry.birthday?.toLowerCase() === birthday.of);
  const saidHoliday = (title: string, days: number) => bulletin.some(entry => !entry.birthday && entry.daysAway === days && repeats(ownWords(title, []), ownWords(entry.text, [])));
  const inBulletin = (event: NewsEvent, days: number) => parties.has(event) || (event.time === null && (saidHoliday(event.title, days)
    || (saidBirthday(event.birthday, days) && (event.family || event.who.length === 0 || event.who.some(name => name.toLowerCase() === event.birthday!.of)))));
  const partyDays = [here, next].map(list => list.filter(event => parties.has(event)).map(event => event.birthday!.of));
  here = here.filter(event => !inBulletin(event, 0));
  next = next.filter(event => !inBulletin(event, 1)
    // Its second day, for the same people.
    && !(event.time === null && here.slice(0, TODAY_MAX).some(other => other.time === null && other.title.toLowerCase() === event.title.toLowerCase() && other.birthday?.of === event.birthday?.of && other.family === event.family && sameNames(other.who, event.who))));

  // A reminder for the same kids says what to do about it ("Library book in your backpack" on library book day).
  const reminders = facts.reminders.reduce<NewsFacts["reminders"]>((all, reminder) => {
    const same = all.find(other => other.title.toLowerCase() === reminder.title.toLowerCase());
    if (!same) all.push({ ...reminder });
    else if (!same.who.split(/, | and /).includes(reminder.who)) same.who = joinWords([...same.who.split(/, | and /), reminder.who]);
    return all;
  }, []);
  here = here.filter(event => event.time !== null || event.who.length === 0
    || !event.who.every(kid => reminders.some(reminder => reminder.who.split(/, | and /).includes(kid) && repeats(words(event.title), words(reminder.title)))));

  // The school changes the show has a line for, and how many days off each is.
  const covered: Array<{ kind: Change; days: number }> = [
    ...(facts.kind === "noSchool" && facts.dayOff && facts.dayOff.reason !== "summer" ? [{ kind: "off" as const, days: 0 }] : []),
    ...(facts.school?.kind === "late" || facts.school?.kind === "early" ? [{ kind: facts.school.kind, days: 0 }] : []),
    ...(facts.tomorrowSchool && !(facts.tomorrowSchool === "off" && facts.dayOff) ? [{ kind: facts.tomorrowSchool, days: 1 }] : []),
    ...facts.schoolAhead.flatMap(({ kind, day }) => { const at = DAYS.findIndex(name => day === `on ${name}`); return at < 0 ? [] : [{ kind, days: (at - dow + 7) % 7 }]; }),
  ];
  const heard = new Set<string>();
  const items = facts.items.filter(item => {
    const text = item.text.join(" ");
    const key = `${item.kid ?? ""}:${text.toLowerCase()}`;
    if (heard.has(key)) return false;
    heard.add(key);
    // A result or a team's news is never what the calendar says.
    if (item.kid || item.kind === "score" || item.kind === "team") return true;
    if (covered.some(({ kind, days }) => { const rest = onlyOn(text, days); return rest !== null && plainChange(rest) === kind; })) return false;
    // Whose, which day and what are all on the calendar, and it says nothing more.
    const kids = kidsIn(text);
    return !([[here.slice(0, TODAY_MAX), 0], [next.slice(0, TOMORROW_MAX), 1]] as const).some(([list, days]) => list.some(event => {
      const rest = onlyOn(text, days, event.minutes);
      return rest !== null && onlyAt(text, event.time) && (event.family ? kids.length === 0 : kids.length > 0 && kids.every(kid => event.who.includes(kid)))
        && repeats(new Set([...words(rest.replace(CLOCK, " "))].filter(word => !ITEM_FILL.has(word))), words(event.title));
    }));
  });
  // Tonight's game, when what was sent in says it's then.
  const sports = [...items.filter(item => item.kind === "score" && !item.kid), ...items.filter(item => item.kind === "team")].slice(0, 2).map(item => item.text.join(" "));
  const game = facts.game && sports.some(text => /\b(?:today|tonight|this (?:afternoon|evening))\b/i.test(text) && text.toLowerCase().includes(facts.game!.team.toLowerCase())
    && [...text.matchAll(/\bat (\d{1,2}(?::\d{2})?)(?![\d:])/gi)].some(found => found[1]!.replace(/:00$/, "") === facts.game!.time.split(" ")[0])) ? null : facts.game;

  const counted: Array<{ own: Set<string>; kids: string[]; days: number }> = [];
  const countdowns = facts.countdowns.filter(({ name, days }) => {
    const own = words(name);
    const kids = kidsIn(name);
    const birthday = birthdayTitle(name);
    if (saidBirthday(birthday, days) || (birthday?.party && partyDays[days]?.includes(birthday.of))) return false;
    const change = plainChange(name);
    if (change && covered.some(entry => entry.kind === change && entry.days === days)) return false;
    // "Winter break", the day it starts.
    if (days === 0 && facts.kind === "noSchool" && /^(?:winter|spring) break$/i.test(name) && name.toLowerCase().startsWith(facts.dayOff?.reason ?? "?")) return false;
    if (counted.some(other => other.days === days && sameNames(other.kids, kids) && repeats(own, other.own))) return false;
    if (days <= 1 && (saidHoliday(name, days) || (days ? next.slice(0, TOMORROW_MAX) : here.slice(0, TODAY_MAX)).some(event => (kids.length === 0 || (!event.family && sameNames(event.who, kids))) && repeats(own, words(event.title))))) return false;
    counted.push({ own, kids, days });
    return true;
  });
  return { ...facts, occasions, today: here, tomorrow: next, reminders, items, game, countdowns };
}

export function newsFacts(input: NewsInput): NewsFacts {
  return eachOnce(allFacts(input));
}

/** A countdown is said every morning from here. */
const COUNT_DAILY = 7;

function allFacts(input: NewsInput): NewsFacts {
  const { summary, now } = input;
  const { today, calendar } = summary;
  const here = dayEvents(input, today);
  const next = dayEvents(input, addDay(today));
  const loaded = calendar.configured && !calendar.pending?.length && calendar.failedCalendars.length === 0 && !calendar.needsParent;
  const alert = activeWeatherAlerts(summary.weatherAlerts, now)[0];
  const alertName = alert ? sayable(alert.event) : null;
  const dow = new Date(`${today}T12:00:00Z`).getUTCDay();
  const gameAt = summary.game ? new Date(summary.game.startsAt) : null;
  const team = summary.game ? sayable(summary.game.teamShort, 40) : null;
  const countdowns = (summary.countdowns ?? [])
    // One made from a calendar event comes without whose it is, or whether it's work: only the ones a parent typed.
    .filter(entry => entry.source === "countdown" && Number.isInteger(entry.daysLeft) && entry.daysLeft >= 0 && entry.daysLeft <= 100 && !privateReason(entry.name) && onlyKnownWords(entry.name.replace(EMOJI, " "), "countdown", (summary.kids ?? []).map(kid => kid.name)))
    // Far off, every fifth day is enough.
    .filter(entry => entry.daysLeft <= COUNT_DAILY || entry.daysLeft % 5 === 0)
    .sort((a, b) => a.daysLeft - b.daysLeft).map(entry => ({ name: sayable(entry.name, 50), days: entry.daysLeft }))
    .filter((entry): entry is { name: string; days: number } => entry.name !== null).slice(0, 2);
  const headlines = (input.headlines ?? []).map(entry => entry.headline)
    .filter(text => typeof text === "string" && !privateReason(text) && !GROWN_UP_NEWS.test(text) && KID_NEWS.test(text) && !PUZZLING.test(text))
    .map(text => sayable(text, 100)).filter((text): text is string => text !== null).slice(0, 2);
  const school = schoolFact(input);
  const kind = dow === 0 || dow === 6 ? "weekend" : school?.kind === "off" ? "noSchool" : school ? "school" : "plain";
  const meal = (type: string) => {
    const planned = summary.meals.find(entry => entry.dayOfWeek === dow && entry.mealType === type)?.meal;
    return planned && mealIsFood(planned) ? sayable(planned) : null;
  };
  const minutesNow = now.getHours() * 60 + now.getMinutes();
  const kids = (summary.kids ?? []).map(kid => firstName(kid.name));
  const nextDay = addDay(today);
  const nextDow = new Date(`${nextDay}T12:00:00Z`).getUTCDay();
  const nextSchool = nextDow === 0 || nextDow === 6 ? undefined : summary.school?.days?.find(entry => entry.date === nextDay)?.kind;
  const nextWeather = weatherFact(summary.weather, nextDay);
  const weather = weatherFact(summary.weather, today);
  return {
    date: today, kind,
    familyName: summary.familyName ?? null,
    today: here.events,
    tomorrow: next.events,
    moreToday: here.events.length > 0 && here.unsaid > 0,
    calendar: here.events.length > 0 ? "events" : !loaded ? "unknown" : here.leftOut > 0 ? "some" : "clear",
    alert: alertName ? { event: alertName, until: alertUntil(alert, now) } : null,
    weather,
    ...outsideFact(input, weather),
    ...schoolAheadFact(input, kind),
    dayOff: dayOffFact(input, kind),
    recess: kind === "school" ? recessFact(input) : [],
    shoutouts: shoutoutsFact(input),
    grabs: grabsFact(input),
    history: historyLine(today),
    schoolHours: kind === "school" ? schoolHoursFact(summary.weather, today) : null,
    school,
    leaving: (summary.departures ?? []).map(entry => ({ entry, minutes: Number(entry.time.slice(0, 2)) * 60 + Number(entry.time.slice(3, 5)) }))
      .filter(({ minutes }) => minutes > minutesNow && minutes < 12 * 60).sort((a, b) => a.minutes - b.minutes)
      .flatMap(({ entry }) => { const name = privateReason(entry.name) || !onlyKnownWords(entry.name, "departure", (summary.kids ?? []).map(kid => kid.name)) ? null : sayable(entry.name, 40); const time = clockWords(entry.time); return name && time ? [{ name, time }] : []; }).slice(0, 2),
    reminders: (summary.reminders ?? []).flatMap(reminder => {
      const who = reminder.personName ? firstName(reminder.personName) : null;
      const title = reminder.doneToday || !who || !kids.includes(who) || privateReason(reminder.title) || /\d/.test(reminder.title) || !onlyKnownWords(reminder.title.replace(EMOJI, " "), "reminder", (summary.kids ?? []).map(kid => kid.name)) ? null : sayable(reminder.title);
      return who && title ? [{ who, title }] : [];
    }).slice(0, 6),
    occasions: (summary.occasions ?? []).filter(entry => entry.daysAway === 0 || entry.daysAway === 1)
      .map(entry => ({ text: occasionWords(entry.text, entry.daysAway), daysAway: entry.daysAway, birthday: entry.kind === "birthday" ? firstName(entry.names?.[0] ?? "") : null })).filter(entry => lineOk(entry.text))
      .sort((a, b) => a.daysAway - b.daysAway),
    breakfast: kind === "school" ? null : meal("breakfast"),
    dinner: meal("dinner"),
    countdowns,
    game: team && gameAt && Number.isFinite(gameAt.getTime()) && localDate(gameAt) === today && gameAt > now ? { team, time: timeWords(gameAt) } : null,
    headlines,
    items: (input.items ?? []).slice(0, 8).flatMap(value => {
      const item = (value ?? {}) as { kind?: unknown; text?: unknown; kid?: unknown; outcome?: unknown };
      const text = Array.isArray(item.text) ? item.text : [];
      const kid = item.kid == null ? null : kids.find(name => name === item.kid);
      if (!ITEM_KINDS.includes(item.kind as NewsItem["kind"]) || kid === undefined || text.length < 1 || text.length > 2 || !text.every(line => typeof line === "string" && lineOk(line) && !sentencePrivateReason(line))) return [];
      return [{ kind: item.kind as NewsItem["kind"], text: text as string[], kid, outcome: item.outcome === "win" || item.outcome === "loss" || item.outcome === "tie" ? item.outcome : null }];
    }),
    tomorrowSchool: nextSchool ?? null,
    tomorrowWeather: nextWeather && { sky: nextWeather.sky, maybe: nextWeather.maybe, high: nextWeather.high },
    wakeName: input.wakeName ?? null,
  };
}
