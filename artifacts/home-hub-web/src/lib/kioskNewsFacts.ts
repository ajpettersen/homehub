import type { KioskSummary } from "../components/kiosk/kioskTypes.ts";
import type { KioskEvent } from "../components/kiosk/KioskCalendar.tsx";
import { alertUntil, activeWeatherAlerts } from "../components/kiosk/weatherAlerts.ts";
import { clockText } from "../components/kiosk/departureTimes.ts";
import { NO_SCHOOL, type KioskSchoolDay } from "../components/kiosk/kioskSchool.ts";
import { isOwnLine } from "./kioskOwnLines.ts";
import { NOT_ON, mealIsFood, onlyKnownWords, privateReason, sentencePrivateReason, sportOnly } from "./kioskNewsPrivacy.ts";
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
}

/** What the calendar can honestly say about a day: "unknown" while it isn't loaded, isn't connected or a calendar failed. */
export type CalendarWord = "events" | "clear" | "some" | "unknown";

export type Sky = "sun" | "partly" | "cloud" | "fog" | "rain" | "snow" | "storm";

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
  tomorrowSchool: "off" | "late" | null;
  tomorrowWeather: { sky: Sky; maybe: boolean; high: number } | null;
  /** The name this screen listens for: no line may say it (lib/kioskWakeName.ts). */
  wakeName: string | null;
}

export interface NewsInput {
  summary: Pick<KioskSummary, "today" | "familyName" | "calendar" | "weather" | "weatherAlerts" | "school" | "schoolMorning" | "kids" | "meals" | "countdowns" | "occasions" | "game" | "routineDay"> & { departures?: ReadonlyArray<{ name: string; time: string }>; reminders?: ReadonlyArray<{ title: string; personName: string | null; doneToday: boolean }> };
  now: Date;
  /** This screen's isSchoolDay for today. */
  schoolDay: boolean;
  /** Every school kid is staying home today: nothing about school (and never why). */
  everyoneHome?: boolean;
  headlines?: ReadonlyArray<{ headline: string }>;
  items?: readonly unknown[];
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
  return { title, who: who as string[], family, named: who.some(name => new RegExp(`(?<!\\p{L})${name!}(?!\\p{L})`, "iu").test(title)), time, minutes };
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
    const same = events.find(other => other.title.toLowerCase() === event.title.toLowerCase() && other.time === event.time);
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

/** A headline that isn't for breakfast with kids: the private words (money, courts, injuries), and these. */
const GROWN_UP_NEWS = /(?<!\p{L})(?:suspen\p{L}*|ban|banned|dies?|dead|deadly|dying|coma|stroke|fatal\p{L}*|hospital\p{L}*|falls?|collaps\p{L}*|passes away|passed|late|memory|heart|ill|illness|bets?|odds|parlay|gambl\p{L}*|kill\p{L}*|shoot(?:ing)?|shot dead|gun|crash\p{L}*|assault\p{L}*|abus\p{L}*|charg\p{L}*|accus\p{L}*|alleg\p{L}*|scandal|drugs?|steroid\p{L}*|weed|alcohol|drunk|surger\p{L}*|torn|acl|out for|season-ending|fined?|feud|slams?|rips?|blasts?|hell|damn|sex\p{L}*|domestic|war|bomb\p{L}*|terror\p{L}*|mourn\p{L}*|tragic|tragedy)(?!\p{L})/iu;

/** …and it must be the kind a child follows: somebody played, won, scored or set a record. Contracts, coaches and trades are skipped. */
const KID_NEWS = /(?<!\p{L})(?:wins?|won|beats?|beating|victory|scor(?:e|es|ed|ing)|goals?|touchdowns?|dunks?|home runs?|hat trick|shutout|overtime|comeback|streak|record|playoffs?|championship|champions?|title|gold|medals?|all-stars?|buzzer-beater|undefeated)(?!\p{L})/iu;
const PUZZLING = /(?<!\p{L})(?:contract|extension|trad(?:e|es|ed)|sign(?:s|ed)|waive[sd]?|agent|agency|draft|coordinator|coach(?:es|ing)?|front office|owner(?:ship)?|expansion|sources?|reports?|analysis|power rankings?|takeaways|preview|fantasy|seed(?:ing)?|roster|cap|vs|mock|prospects?|portal|recruit\p{L}*|roe|cta|rbi|era)(?!\p{L})|[?:;$]/iu;

/** Whose birthday a title is about, in lower case ("" when it doesn't say), or null when it isn't about one. */
function birthdayOf(title: string, who: readonly string[]): string | null {
  if (!/(?<!\p{L})birthday(?!\p{L})/iu.test(title)) return null;
  return (/([\p{L}'’-]+?)['’]s\s+(?:\d+\p{L}*\s+)?birthday/iu.exec(title)?.[1] ?? (who.length === 1 ? who[0]! : "")).toLowerCase();
}
/**
 * One birthday is announced twice at most, wherever it comes from. The
 * bulletin goes first; a calendar entry or a countdown that only repeats it
 * ("Mia's birthday") is left out, and a party with a time may still be said.
 */
function birthdaysOnce(facts: NewsFacts): NewsFacts {
  const said = new Map<string, number>();
  const allow = (whose: string | null, only: boolean) => {
    if (whose === null) return true;
    const times = said.get(whose) ?? 0;
    if (times >= (only ? 1 : 2)) return false;
    said.set(whose, times + 1);
    return true;
  };
  const only = (title: string) => /birthday\W*$/iu.test(title);
  const occasions = facts.occasions.filter(entry => allow(entry.birthday?.toLowerCase() ?? null, true));
  const today = facts.today.filter(event => allow(birthdayOf(event.title, event.who), only(event.title)));
  const tomorrow = facts.tomorrow.filter(event => allow(birthdayOf(event.title, event.who), only(event.title)));
  const countdowns = facts.countdowns.filter(entry => allow(birthdayOf(entry.name, []), true));
  return { ...facts, occasions, today, tomorrow, countdowns };
}

export function newsFacts(input: NewsInput): NewsFacts {
  return birthdaysOnce(allFacts(input));
}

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
  return {
    date: today, kind,
    familyName: summary.familyName ?? null,
    today: here.events,
    tomorrow: next.events,
    moreToday: here.events.length > 0 && here.unsaid > 0,
    calendar: here.events.length > 0 ? "events" : !loaded ? "unknown" : here.leftOut > 0 ? "some" : "clear",
    alert: alertName ? { event: alertName, until: alertUntil(alert, now) } : null,
    weather: weatherFact(summary.weather, today),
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
    tomorrowSchool: nextSchool === "off" || nextSchool === "late" ? nextSchool : null,
    tomorrowWeather: nextWeather && { sky: nextWeather.sky, maybe: nextWeather.maybe, high: nextWeather.high },
    wakeName: input.wakeName ?? null,
  };
}
