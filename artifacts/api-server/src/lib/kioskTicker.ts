// The wall screen's news ticker: short, ready-made lines, one shown at a time
// (components/kiosk/KioskTicker.tsx). Everything here is pure, so the rules
// can be tested without a database or the network; lib/kioskTickerFeed.ts
// gathers the data and routes/kioskTicker.ts serves it.
//
// What may go in a line: team names and scores, school days off, countdowns
// and birthdays, garbage night, kids' stars, how many grocery items were added
// in the last few hours (a count, never names: the owner's choice, 2026-12-14),
// message-board notes (already on the screen, and moderated), kid-safe fun,
// and sunset/first snow. Never adults' own things (workouts, to-dos, email, money,
// project notes), never a link, an id or anything secret.

import type { TickerTeam } from "@workspace/db";
import type { SchoolDay } from "./schoolCalendar";

export type { TickerTeam };

/**
 * Setting keys. Since 2026-12-15 the ticker shows only the verse of the day (lib/kioskVerse.ts); "sports" (and
 * the teams) now only switch the morning screen's Sports news, and the rest are kept so stored settings still read.
 */
export const TICKER_KINDS = ["sports", "school", "countdowns", "trash", "stars", "family", "fun", "joke", "season", "verse"] as const;
export type TickerKind = typeof TICKER_KINDS[number];

export const TICKER_ICONS = [
  "football", "hockey", "basketball", "baseball",
  "school", "countdown", "birthday", "holiday",
  "trash", "recycle", "star", "trophy",
  "grocery", "note", "fact", "joke", "history",
  "sunset", "snow", "verse",
] as const;
export type TickerIcon = typeof TICKER_ICONS[number];

/** One line for the ticker. `detail` is what the tap-for-more pop-up adds (null: nothing more to say). */
export interface TickerItem {
  id: string;
  kind: TickerKind;
  icon: TickerIcon;
  text: string;
  detail: string | null;
}

/** A line plus how it sorts: lower rank first, then newer first. Rank never leaves the server. */
export interface RankedItem extends TickerItem { rank: number; at: number }

/** How relevant each sort of line is (lower shows first). */
export const RANK = {
  live: 10,
  schoolSoon: 15,
  trashTonight: 20,
  starsJustNow: 30,
  familyJustNow: 35,
  final: 40,
  gameToday: 45,
  countdownWeek: 50,
  gameLater: 60,
  season: 65,
  countdownLater: 70,
  leaderboard: 75,
  fun: 90,
  joke: 95,
} as const;

export const MAX_ITEMS = 24;
/** The crawl shows a line whole (owner, 2026-12-14: "This is getting cut off"); longer ones end at a sentence or a word. */
export const TEXT_MAX = 200;
export const DETAIL_MAX = 240;
export const MAX_TEAMS = 12;

// ---------------------------------------------------------------------------
// Settings

/** ESPN's public site API, by league. Only these leagues can be followed. */
export const TICKER_LEAGUES = {
  "nfl": { path: "football/nfl", label: "NFL", icon: "football" },
  "nhl": { path: "hockey/nhl", label: "NHL", icon: "hockey" },
  "nba": { path: "basketball/nba", label: "NBA", icon: "basketball" },
  "wnba": { path: "basketball/wnba", label: "WNBA", icon: "basketball" },
  "mlb": { path: "baseball/mlb", label: "MLB", icon: "baseball" },
  "college-football": { path: "football/college-football", label: "College football", icon: "football" },
  "mens-college-basketball": { path: "basketball/mens-college-basketball", label: "Men's college basketball", icon: "basketball" },
  "womens-college-basketball": { path: "basketball/womens-college-basketball", label: "Women's college basketball", icon: "basketball" },
} as const satisfies Record<string, { path: string; label: string; icon: TickerIcon }>;
export type TickerLeague = keyof typeof TICKER_LEAGUES;

export function isTickerLeague(value: unknown): value is TickerLeague {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(TICKER_LEAGUES, value);
}

/** The Minnesota teams, until a parent picks others (the owner hasn't confirmed the list yet). */
export const DEFAULT_TEAMS: TickerTeam[] = [
  { league: "nfl", id: "16", name: "Minnesota Vikings" },
  { league: "nhl", id: "30", name: "Minnesota Wild" },
  { league: "mlb", id: "9", name: "Minnesota Twins" },
  { league: "nba", id: "16", name: "Minnesota Timberwolves" },
  { league: "wnba", id: "8", name: "Minnesota Lynx" },
  { league: "college-football", id: "135", name: "Minnesota Golden Gophers" },
  { league: "mens-college-basketball", id: "135", name: "Minnesota Golden Gophers" },
  { league: "womens-college-basketball", id: "135", name: "Minnesota Golden Gophers" },
];

export type Recycling = "none" | "weekly" | "biweekly";

export interface TickerSettings {
  enabled: boolean;
  kinds: Record<TickerKind, boolean>;
  teams: TickerTeam[];
  /** 0 = Sunday … 6 = Saturday, or null. */
  trashWeekday: number | null;
  recycling: Recycling;
  /** A recycling pickup day (YYYY-MM-DD) to count every other week from. */
  recyclingStart: string | null;
  /** How many hours the verse of the day shows, from the end of the wall screen's night clock (1–12). */
  verseHours: number;
}

/** The verse's hours when nobody picked (and before migration 0119). */
export const VERSE_DEFAULT_HOURS = 3;

export function allKindsOn(): Record<TickerKind, boolean> {
  return Object.fromEntries(TICKER_KINDS.map(kind => [kind, true])) as Record<TickerKind, boolean>;
}

export const TICKER_DEFAULTS: TickerSettings = {
  enabled: true,
  kinds: allKindsOn(),
  teams: DEFAULT_TEAMS,
  trashWeekday: null,
  recycling: "none",
  recyclingStart: null,
  verseHours: VERSE_DEFAULT_HOURS,
};

/** Plain words only: letters, digits, spaces and a little punctuation; nothing that could be markup or a link. */
export function cleanLine(value: unknown, max: number): string {
  if (typeof value !== "string") return "";
  const flat = value.normalize("NFKC").replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, " ")
    .replace(/[<>{}[\]\\`|^~]/g, "").replace(/https?:\/\/\S+|www\.\S+/gi, "").replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  return cutAtWord(flat, max);
}

/** Up to `max` characters ending at a whole word ("Ame…" never), with "…"; mid-word only when one word is that long. */
export function cutAtWord(text: string, max: number): string {
  if (text.length <= max) return text;
  const room = text.slice(0, max - 1);
  const space = room.lastIndexOf(" ");
  const cut = space >= max * 0.6 ? room.slice(0, space) : room;
  return `${cut.replace(/[\s,;:·–-]+$/, "")}…`;
}

/** The first sentence, when there's a whole one of a readable length; otherwise the text as it is. */
export function firstSentence(text: string): string {
  // A sentence ends at . ! or ? followed by a space and a capital or digit; "U.S." and "St. Paul" aren't ends (a lone capital before the dot).
  const pattern = /[.!?](?=\s+["'(]?[A-Z0-9])/g;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    const end = match.index + 1;
    if (/(^|\s)(?:[A-Z]|Mr|Mrs|Ms|Dr|St|Jr|Sr|Mt|No|vs)\.$/.test(text.slice(0, end))) continue;
    if (end >= 25) return text.slice(0, end);
  }
  return text;
}

/** A crawl line: whole up to TEXT_MAX, else its first sentences that fit, else cut at a word. */
export function fitLine(text: string, max = TEXT_MAX): string {
  if (text.length <= max) return text;
  const sentence = firstSentence(text);
  if (sentence !== text && sentence.length <= max) {
    // As many whole sentences as fit.
    let fitted = sentence;
    for (let rest = text.slice(sentence.length).trimStart(); rest;) {
      const next = firstSentence(rest);
      if (next === rest || fitted.length + 1 + next.length > max) break;
      fitted = `${fitted} ${next}`;
      rest = rest.slice(next.length).trimStart();
    }
    return fitted;
  }
  return cutAtWord(text, max);
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
function isDateOnly(value: unknown): value is string {
  return typeof value === "string" && DATE_ONLY.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`))
    && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value;
}

export function parseTeams(value: unknown): TickerTeam[] | null {
  if (!Array.isArray(value) || value.length > MAX_TEAMS) return null;
  const teams: TickerTeam[] = [];
  const seen = new Set<string>();
  for (const entry of value) {
    if (!entry || typeof entry !== "object") return null;
    const { league, id, name } = entry as Record<string, unknown>;
    if (!isTickerLeague(league) || typeof id !== "string" || !/^\d{1,6}$/.test(id)) return null;
    const clean = cleanLine(name, 60);
    if (!clean) return null;
    const key = `${league}:${id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    teams.push({ league, id, name: clean });
  }
  return teams;
}

/** A stored row (or a request body) as settings: null if anything isn't one of the choices. */
export function parseTickerSettings(value: unknown): TickerSettings | null {
  if (!value || typeof value !== "object") return null;
  const body = value as Record<string, unknown>;
  if (typeof body.enabled !== "boolean") return null;
  const kinds = allKindsOn();
  if (body.kinds !== undefined) {
    if (!body.kinds || typeof body.kinds !== "object" || Array.isArray(body.kinds)) return null;
    for (const [kind, on] of Object.entries(body.kinds as Record<string, unknown>)) {
      if (!(TICKER_KINDS as readonly string[]).includes(kind)) continue;
      if (typeof on !== "boolean") return null;
      kinds[kind as TickerKind] = on;
    }
    // The joke had no switch of its own before: it followed "fun".
    if (!("joke" in (body.kinds as object)) && kinds.fun === false) kinds.joke = false;
  }
  const teams = body.teams === null || body.teams === undefined ? DEFAULT_TEAMS : parseTeams(body.teams);
  if (!teams) return null;
  const trashWeekday = body.trashWeekday ?? null;
  if (trashWeekday !== null && !(Number.isInteger(trashWeekday) && (trashWeekday as number) >= 0 && (trashWeekday as number) <= 6)) return null;
  const recycling = body.recycling ?? "none";
  if (recycling !== "none" && recycling !== "weekly" && recycling !== "biweekly") return null;
  const recyclingStart = body.recyclingStart ?? null;
  if (recyclingStart !== null && !isDateOnly(recyclingStart)) return null;
  if (recycling !== "none" && trashWeekday === null) return null;
  if (recycling === "biweekly" && recyclingStart === null) return null;
  const verseHours = body.verseHours ?? VERSE_DEFAULT_HOURS;
  if (!(Number.isInteger(verseHours) && (verseHours as number) >= 1 && (verseHours as number) <= 12)) return null;
  return {
    enabled: body.enabled,
    kinds,
    teams,
    trashWeekday: trashWeekday as number | null,
    recycling,
    recyclingStart: recycling === "biweekly" ? recyclingStart as string : null,
    verseHours: verseHours as number,
  };
}

// ---------------------------------------------------------------------------
// Dates and times (all in the household's own zone)

export interface LocalNow {
  /** YYYY-MM-DD */
  date: string;
  /** 0–23 */
  hour: number;
  /** 0 = Sunday */
  weekday: number;
  /** Milliseconds, for "how long ago". */
  ms: number;
}

export function localNow(timeZone: string, now = new Date()): LocalNow {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-US", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23",
  }).formatToParts(now).map(part => [part.type, part.value]));
  const date = `${parts.year}-${parts.month}-${parts.day}`;
  return { date, hour: Number(parts.hour) % 24, weekday: new Date(`${date}T00:00:00Z`).getUTCDay(), ms: now.getTime() };
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

function weekdayOf(date: string): number {
  return new Date(`${date}T00:00:00Z`).getUTCDay();
}

/** "7 PM" / "7:30 PM" from "HH:MM". */
export function clockTime(hhmm: string): string {
  const [h, m] = hhmm.split(":").map(Number);
  const suffix = h >= 12 ? "PM" : "AM";
  const hour = h % 12 === 0 ? 12 : h % 12;
  return m ? `${hour}:${String(m).padStart(2, "0")} ${suffix}` : `${hour} ${suffix}`;
}

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** "today", "tomorrow", "Saturday", or "Dec 27" for something a week or more off. */
export function dayWord(today: string, date: string): string {
  const days = daysBetween(today, date);
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  if (days > 1 && days < 7) return DAY_NAMES[weekdayOf(date)];
  const d = new Date(`${date}T00:00:00Z`);
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

// ---------------------------------------------------------------------------
// Countdowns: holidays, birthdays, a parent's own

/** Western Easter (anonymous Gregorian computus). */
export function easter(year: number): string {
  const a = year % 19, b = Math.floor(year / 100), c = year % 100;
  const d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31), day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** The nth (1-based) given weekday of a month. */
function nthWeekday(year: number, month: number, weekday: number, n: number): string {
  const first = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const day = 1 + ((weekday - first + 7) % 7) + (n - 1) * 7;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function holidaysIn(year: number): Array<{ name: string; date: string }> {
  const y = String(year);
  return [
    { name: "New Year's Day", date: `${y}-01-01` },
    { name: "Valentine's Day", date: `${y}-02-14` },
    { name: "St. Patrick's Day", date: `${y}-03-17` },
    { name: "Easter", date: easter(year) },
    { name: "Mother's Day", date: nthWeekday(year, 5, 0, 2) },
    { name: "Father's Day", date: nthWeekday(year, 6, 0, 3) },
    { name: "the Fourth of July", date: `${y}-07-04` },
    { name: "Halloween", date: `${y}-10-31` },
    { name: "Thanksgiving", date: nthWeekday(year, 11, 4, 4) },
    { name: "Christmas", date: `${y}-12-25` },
  ];
}

/** How far ahead each sort of countdown is worth a line. */
export const HOLIDAY_DAYS_AHEAD = 30;
export const BIRTHDAY_DAYS_AHEAD = 30;
export const PARENT_COUNTDOWN_DAYS_AHEAD = 120;

function countdownText(name: string, days: number): string {
  if (days === 0) return `Today is ${name}!`;
  if (days === 1) return `${capitalize(name)} is tomorrow!`;
  return `${days} days to ${name}`;
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** The next date (today or later) a birthday falls on; 29 Feb falls on 28 Feb in other years. */
export function nextBirthday(birthDate: string, today: string): string | null {
  if (!isDateOnly(birthDate)) return null;
  const [, month, day] = birthDate.split("-").map(Number);
  for (const year of [Number(today.slice(0, 4)), Number(today.slice(0, 4)) + 1]) {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    const d = month === 2 && day === 29 && !leap ? 28 : day;
    const date = `${year}-${String(month).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    if (date >= today) return date;
  }
  return null;
}

export function firstName(name: string): string {
  return cleanLine(name, 40).split(" ")[0] ?? "";
}

export function countdownItems(input: {
  today: string;
  members: Array<{ id: number; name: string; birthDate: string | null }>;
  countdowns: Array<{ id: number; name: string; onDate: string }>;
}): RankedItem[] {
  const { today } = input;
  const items: RankedItem[] = [];
  const year = Number(today.slice(0, 4));
  for (const holiday of [...holidaysIn(year), ...holidaysIn(year + 1)]) {
    const days = daysBetween(today, holiday.date);
    if (days < 0 || days > HOLIDAY_DAYS_AHEAD) continue;
    items.push({
      id: `holiday:${holiday.date}`, kind: "countdowns", icon: "holiday",
      text: countdownText(holiday.name, days), detail: null,
      rank: days <= 7 ? RANK.countdownWeek : RANK.countdownLater, at: -days,
    });
  }
  for (const member of input.members) {
    if (!member.birthDate) continue;
    const date = nextBirthday(member.birthDate, today);
    const name = firstName(member.name);
    if (!date || !name) continue;
    const days = daysBetween(today, date);
    if (days > BIRTHDAY_DAYS_AHEAD) continue;
    items.push({
      id: `birthday:${member.id}:${date}`, kind: "countdowns", icon: "birthday",
      text: days === 0 ? `Happy birthday, ${name}!` : days === 1 ? `${name}'s birthday is tomorrow!` : `${days} days to ${name}'s birthday`,
      detail: null,
      rank: days <= 7 ? RANK.countdownWeek : RANK.countdownLater, at: -days,
    });
  }
  for (const countdown of input.countdowns) {
    const name = cleanLine(countdown.name, 60);
    const days = daysBetween(today, countdown.onDate);
    if (!name || days < 0 || days > PARENT_COUNTDOWN_DAYS_AHEAD) continue;
    items.push({
      id: `countdown:${countdown.id}`, kind: "countdowns", icon: "countdown",
      text: countdownText(name, days), detail: null,
      rank: days <= 7 ? RANK.countdownWeek : RANK.countdownLater, at: -days,
    });
  }
  return items;
}

// ---------------------------------------------------------------------------
// Garbage and recycling night

/** From this hour the evening before pickup, the ticker says to put the bins out. */
export const TRASH_EVENING_HOUR = 15;

export function trashItem(settings: Pick<TickerSettings, "trashWeekday" | "recycling" | "recyclingStart">, now: LocalNow): RankedItem | null {
  if (settings.trashWeekday === null || now.hour < TRASH_EVENING_HOUR) return null;
  const pickup = addDays(now.date, 1);
  if (weekdayOf(pickup) !== settings.trashWeekday) return null;
  let recycling = settings.recycling === "weekly";
  if (settings.recycling === "biweekly" && settings.recyclingStart) {
    const weeks = Math.floor(daysBetween(settings.recyclingStart, pickup) / 7);
    recycling = ((weeks % 2) + 2) % 2 === 0;
  }
  return {
    id: `trash:${pickup}`, kind: "trash", icon: recycling ? "recycle" : "trash",
    text: recycling ? "Garbage and recycling night: bins out tonight" : "Garbage night: bins out tonight",
    detail: recycling ? "Pickup is tomorrow, with recycling." : "Pickup is tomorrow. No recycling this week.",
    rank: RANK.trashTonight, at: 0,
  };
}

// ---------------------------------------------------------------------------
// School days off, late starts, early releases (from the school calendar)

function isSchoolDay(days: SchoolDay[], date: string): boolean {
  const weekday = weekdayOf(date);
  if (weekday === 0 || weekday === 6) return false;
  return days.find(day => day.date === date)?.kind !== "off";
}

function previousWeekday(date: string): string {
  let d = addDays(date, -1);
  while ([0, 6].includes(weekdayOf(d))) d = addDays(d, -1);
  return d;
}

function schoolLine(day: SchoolDay, when: "today" | "tomorrow"): { text: string; icon: TickerIcon } {
  if (day.kind === "off") return { text: `No school ${when}`, icon: "school" };
  if (day.kind === "late") {
    const delay = day.delayMinutes ? ` (${day.delayMinutes % 60 === 0 ? `${day.delayMinutes / 60} hour${day.delayMinutes === 60 ? "" : "s"}` : `${day.delayMinutes} minutes`})` : "";
    return { text: `Late start ${when}${delay}`, icon: "school" };
  }
  return { text: `Early release ${when}${day.time ? ` at ${clockTime(day.time)}` : ""}`, icon: "school" };
}

/**
 * Today's (until 3 PM) and tomorrow's (from noon) school news. A day off only
 * makes a line when it breaks a run of school days, so a two-week break says
 * "No school tomorrow" once, not every day.
 */
export function schoolItems(days: SchoolDay[] | null, now: LocalNow): RankedItem[] {
  if (!days) return [];
  const items: RankedItem[] = [];
  const consider = (date: string, when: "today" | "tomorrow") => {
    const weekday = weekdayOf(date);
    if (weekday === 0 || weekday === 6) return;
    const day = days.find(entry => entry.date === date);
    if (!day) return;
    if (day.kind === "off" && !isSchoolDay(days, previousWeekday(date))) return;
    const line = schoolLine(day, when);
    items.push({ id: `school:${date}:${day.kind}`, kind: "school", icon: line.icon, text: line.text, detail: null, rank: RANK.schoolSoon, at: when === "today" ? 1 : 0 });
  };
  if (now.hour < 15) consider(now.date, "today");
  if (now.hour >= 12) consider(addDays(now.date, 1), "tomorrow");
  return items;
}

// ---------------------------------------------------------------------------
// Kids' stars

/** How long "just earned" stays news. */
export const RECENT_STARS_MS = 3 * 60 * 60_000;

export function starItems(input: {
  kids: Array<{ memberId: string; name: string; balance: number }>;
  recent: Array<{ memberId: number; points: number; createdAt: Date }>;
  nowMs: number;
}): RankedItem[] {
  const names = new Map(input.kids.map(kid => [kid.memberId, firstName(kid.name)]));
  const earned = new Map<string, { points: number; at: number }>();
  for (const row of input.recent) {
    if (row.points <= 0 || input.nowMs - row.createdAt.getTime() > RECENT_STARS_MS) continue;
    const key = String(row.memberId);
    if (!names.get(key)) continue;
    const found = earned.get(key) ?? { points: 0, at: 0 };
    earned.set(key, { points: found.points + row.points, at: Math.max(found.at, row.createdAt.getTime()) });
  }
  const items: RankedItem[] = [...earned].map(([memberId, { points, at }]) => ({
    id: `stars:${memberId}:${at}`, kind: "stars" as const, icon: "star" as const,
    text: `${names.get(memberId)} just earned ${points} star${points === 1 ? "" : "s"}!`, detail: null,
    rank: RANK.starsJustNow, at,
  }));
  const ranked = input.kids.filter(kid => names.get(kid.memberId)).slice().sort((a, b) => b.balance - a.balance);
  if (ranked.length >= 2 && ranked.some(kid => kid.balance > 0)) {
    const line = ranked.map(kid => `${names.get(kid.memberId)} ${kid.balance}`);
    items.push({
      id: "stars:leaderboard", kind: "stars", icon: "trophy",
      text: cleanLine(`Stars: ${line.join(" · ")}`, TEXT_MAX),
      detail: ranked.map((kid, index) => `${index + 1}. ${names.get(kid.memberId)}: ${kid.balance} star${kid.balance === 1 ? "" : "s"}`).join("\n"),
      rank: RANK.leaderboard, at: 0,
    });
  }
  return items;
}

// ---------------------------------------------------------------------------
// Family additions: grocery items and message-board notes

export const RECENT_FAMILY_MS = 4 * 60 * 60_000;

export function familyItems(input: {
  /** When each grocery item was added. Only times: the owner chose a count, never names (2026-12-14). */
  groceries: Array<{ createdAt: Date }>;
  notes: Array<{ id: string; text: string; authorName: string | null; createdAt: string }>;
  nowMs: number;
}): RankedItem[] {
  const items: RankedItem[] = [];
  const recent = input.groceries
    .map(item => item.createdAt.getTime())
    .filter(at => input.nowMs - at <= RECENT_FAMILY_MS)
    .sort((a, b) => b - a);
  if (recent.length) {
    const count = recent.length;
    items.push({
      id: `grocery:${recent[0]}:${count}`, kind: "family", icon: "grocery",
      text: `${count} item${count === 1 ? "" : "s"} added to the grocery list`,
      detail: null,
      rank: RANK.familyJustNow, at: recent[0],
    });
  }
  for (const note of input.notes) {
    const at = Date.parse(note.createdAt);
    if (!Number.isFinite(at) || input.nowMs - at > RECENT_FAMILY_MS) continue;
    const who = note.authorName ? firstName(note.authorName) : "";
    items.push({
      id: `note:${note.id}`, kind: "family", icon: "note",
      text: who ? `New note from ${who} on the board` : "New note on the board",
      detail: cleanLine(note.text, DETAIL_MAX) || null,
      rank: RANK.familyJustNow, at,
    });
  }
  return items;
}

// ---------------------------------------------------------------------------
// Seasonal touches from the weather we already have

/** A snow season starts on 1 August: the first snow after that is "the first snow of the year". */
export function snowSeasonStart(date: string): string {
  const year = Number(date.slice(0, 4));
  return date.slice(5) >= "08-01" ? `${year}-08-01` : `${year - 1}-08-01`;
}

/** Snow (at least a tenth of an inch in some hour) in today's forecast. */
export function snowToday(hourly: Array<{ time: string; snowfallIn?: number }> | undefined, today: string): boolean {
  return (hourly ?? []).some(hour => hour.time.startsWith(today) && (hour.snowfallIn ?? 0) >= 0.1);
}

/** Whether today is the season's first snow, given the first snow day stored so far. Returns the day to store, if any. */
export function firstSnow(stored: string | null, snowsToday: boolean, today: string): { isFirst: boolean; store: string | null } {
  const seasonStart = snowSeasonStart(today);
  const thisSeason = stored && stored >= seasonStart ? stored : null;
  if (thisSeason) return { isFirst: thisSeason === today, store: null };
  if (!snowsToday) return { isFirst: false, store: null };
  return { isFirst: true, store: today };
}

export function seasonItems(input: { sunset: string | null; nowLocal: string | null; firstSnowToday: boolean; today: string }): RankedItem[] {
  const items: RankedItem[] = [];
  // Sunset is the forecast place's wall-clock time ("2026-12-14T16:32"); so is nowLocal.
  if (input.sunset && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(input.sunset) && (!input.nowLocal || input.nowLocal < input.sunset)) {
    items.push({
      id: `sunset:${input.sunset.slice(0, 10)}`, kind: "season", icon: "sunset",
      text: `Sunset tonight at ${clockTime(input.sunset.slice(11, 16))}`, detail: null,
      rank: RANK.season, at: 0,
    });
  }
  if (input.firstSnowToday) {
    items.push({
      id: `first-snow:${input.today}`, kind: "season", icon: "snow",
      text: "First snow of the season today!", detail: "Time to find the mittens and the sleds.",
      rank: RANK.live + 5, at: 0,
    });
  }
  return items;
}

/** The forecast place's own "now" as "YYYY-MM-DDTHH:MM", from its UTC offset. */
export function forecastNow(utcOffsetSeconds: number | undefined, now = new Date()): string | null {
  if (typeof utcOffsetSeconds !== "number") return null;
  return new Date(now.getTime() + utcOffsetSeconds * 1000).toISOString().slice(0, 16);
}

// ---------------------------------------------------------------------------
// Putting it together

/** Most relevant first, then newest; ids unique; at most MAX_ITEMS; texts trimmed. Rank and time stay here. */
// ---------------------------------------------------------------------------
// The calm mix (owner, 2026-12-14: "slower and has less stuff"): the games
// (one line each, at most MAX_SPORTS), then one family thing, the nearest
// countdown, one fact and one joke. Everything else is left out.

export const MAX_SPORTS = 3;
/** Family things, one at a time, most relevant first (RANK). The leaderboard isn't one. */
export const FAMILY_KINDS: readonly TickerKind[] = ["school", "trash", "stars", "family"];

export function calmItems(items: RankedItem[]): RankedItem[] {
  const byRank = items.slice().sort((a, b) => a.rank - b.rank || b.at - a.at);
  const first = (pick: (item: RankedItem) => boolean) => byRank.find(pick);
  const sports = byRank.filter(item => item.kind === "sports").slice(0, MAX_SPORTS);
  const family = first(item => FAMILY_KINDS.includes(item.kind) && item.id !== "stars:leaderboard");
  // Nearest first: `at` is minus the days to go.
  const countdown = items.filter(item => item.kind === "countdowns").sort((a, b) => b.at - a.at || a.rank - b.rank)[0];
  const fact = first(item => item.kind === "fun");
  const joke = first(item => item.kind === "joke");
  return [...sports, family, countdown, fact, joke].filter((item): item is RankedItem => !!item);
}

export function finishItems(items: RankedItem[]): TickerItem[] {
  const seen = new Set<string>();
  return items
    .slice()
    .sort((a, b) => a.rank - b.rank || b.at - a.at)
    .filter(item => {
      if (seen.has(item.id) || !item.text) return false;
      seen.add(item.id);
      return true;
    })
    .slice(0, MAX_ITEMS)
    .map(item => ({
      id: item.id,
      kind: item.kind,
      icon: item.icon,
      text: fitLine(cleanLine(item.text, TEXT_MAX * 2)),
      detail: item.detail ? item.detail.split("\n").map(line => cleanLine(line, DETAIL_MAX)).join("\n").slice(0, DETAIL_MAX) : null,
    }));
}
