// The wall screen ticker's shared pieces: its settings (Settings → Wall screen → Verse of the day, plus the teams
// the morning screen's Sports news follows), the line shape (components/kiosk/KioskTicker.tsx), plain-text
// cleaning and a few date helpers. Since 2026-12-15 the only line is the verse of the day (lib/kioskVerse.ts,
// lib/kioskTickerFeed.ts); the games, countdowns, garbage night, stars, family, fun and season lines were removed,
// but their stored settings (kinds, garbage night) still read. Never a link, an id or anything secret in a line.

import type { TickerTeam } from "@workspace/db";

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

export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

// ---------------------------------------------------------------------------
// Holidays and birthdays (lib/occasions.ts uses these)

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
export function nthWeekday(year: number, month: number, weekday: number, n: number): string {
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

// ---------------------------------------------------------------------------
// Putting it together

/** Most relevant first, then newest; ids unique; at most MAX_ITEMS; texts trimmed. Rank and time stay here. */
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
