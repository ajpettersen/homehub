// Which kind of verse a date gets on the wall screen (owner, 2026-12-18: "Bible verses should be more seasonal").
// Pure date math on the household's local date: no fetch, no AI, the same answer on every screen all day.
//
// In order, a date is:
//   1. a day with its own verse: Christmas Eve and Day, New Year's Day, Epiphany, Ash Wednesday, Palm Sunday,
//      Maundy Thursday, Good Friday, Holy Saturday, Easter, Ascension, Pentecost, Valentine's Day, Mother's Day,
//      Father's Day, Thanksgiving;
//   2. a day of a season with its own pool, every day: Advent (to Dec 16, then its last week to Dec 23), Christmas
//      (Dec 26–31), Holy Week (Monday to Wednesday), Thanksgiving week (Sunday to Saturday), back to school (the
//      Tuesday to Friday after Labor Day);
//   3. a day of a long season, every other day (the general list on the others): Lent, Eastertide, and Jan 2–5
//      (Christmas and New Year take turns there);
//   4. an ordinary day: the season of the year (winter, spring, summer, fall) every other day, the general list on
//      the others.
// "Every other day" is the parity of the day number, so it's the same in every house. A pool is walked in order from
// its season's first day, starting each year where `SEASON_USES_MAX` days further on, so a season never shows a verse
// twice and the next year's starts somewhere else. Easter is the anonymous Gregorian computus (kioskTicker.ts).

import { easter, nthWeekday } from "./kioskTicker";

export type VerseDay =
  | "christmasEve" | "christmasDay" | "newYearsDay" | "epiphany" | "valentinesDay" | "ashWednesday" | "palmSunday"
  | "maundyThursday" | "goodFriday" | "holySaturday" | "easterDay" | "ascensionDay" | "pentecost" | "mothersDay"
  | "fathersDay" | "thanksgivingDay";

export type VersePool =
  | "advent" | "adventLastWeek" | "christmas" | "newYear" | "winter" | "lent" | "holyWeek" | "eastertide" | "spring"
  | "summer" | "backToSchool" | "fall" | "thanksgiving";

/** What a date is before counting: its own day, a pool's day (with the day that season began), or the general list. */
export type VerseSlot =
  | { kind: "day"; day: VerseDay }
  | { kind: "pool"; pool: VersePool; start: number }
  | { kind: "general" };

/** A slot plus, for a pool, how many earlier days of the same season drew from it. */
export type VersePlan =
  | { kind: "day"; day: VerseDay }
  | { kind: "pool"; pool: VersePool; start: number; use: number }
  | { kind: "general" };

/**
 * The most days one season can draw from its pool, over every year (test:kiosk-verse-seasons works it out for
 * 1900–2500 and checks these). Each pool has at least this many verses, and each year's walk starts this far on.
 */
export const SEASON_USES_MAX: Readonly<Record<VersePool, number>> = {
  advent: 20, adventLastWeek: 7, christmas: 8, newYear: 2, winter: 28, lent: 19, holyWeek: 3, eastertide: 24,
  spring: 11, summer: 46, backToSchool: 4, fall: 41, thanksgiving: 6,
};

/**
 * The season's name on the verse's detail card ("For Advent"), shown under the reference when the verse is tapped.
 * Winter, spring, summer and fall get none: "For winter" says nothing the verse doesn't.
 */
export const VERSE_LABELS: Readonly<Record<VerseDay | VersePool, string | null>> = {
  christmasEve: "Christmas Eve", christmasDay: "Christmas Day", newYearsDay: "New Year's Day", epiphany: "Epiphany",
  valentinesDay: "Valentine's Day", ashWednesday: "Ash Wednesday", palmSunday: "Palm Sunday",
  maundyThursday: "Maundy Thursday", goodFriday: "Good Friday", holySaturday: "Holy Saturday", easterDay: "Easter",
  ascensionDay: "Ascension Day", pentecost: "Pentecost", mothersDay: "Mother's Day", fathersDay: "Father's Day",
  thanksgivingDay: "Thanksgiving",
  advent: "Advent", adventLastWeek: "Advent", christmas: "Christmas", newYear: "the New Year", winter: null,
  lent: "Lent", holyWeek: "Holy Week", eastertide: "Easter", spring: null, summer: null,
  backToSchool: "the new school year", fall: null, thanksgiving: "Thanksgiving",
};

const DAY_MS = 86_400_000;

/** Days since 1970-01-01 for a "YYYY-MM-DD" date; NaN for anything else. */
export function dayNumber(date: string): number {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return Number.NaN;
  const ms = Date.parse(`${date}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === date ? Math.round(ms / DAY_MS) : Number.NaN;
}

/** The "YYYY-MM-DD" date of a day number. */
export function dateOfDay(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

interface YearMarks {
  easter: number;
  /** The first Sunday of Advent: the fourth Sunday before Christmas (Nov 27 – Dec 3). */
  advent: number;
  mothersDay: number;
  fathersDay: number;
  thanksgiving: number;
  laborDay: number;
}

const marksByYear = new Map<number, YearMarks>();

function marks(year: number): YearMarks {
  const known = marksByYear.get(year);
  if (known) return known;
  const christmasEve = dayNumber(`${String(year).padStart(4, "0")}-12-24`);
  const sundayBefore = christmasEve - new Date(christmasEve * DAY_MS).getUTCDay(); // Advent's fourth Sunday, Dec 18–24
  const found: YearMarks = {
    easter: dayNumber(easter(year)),
    advent: sundayBefore - 21,
    mothersDay: dayNumber(nthWeekday(year, 5, 0, 2)),
    fathersDay: dayNumber(nthWeekday(year, 6, 0, 3)),
    thanksgiving: dayNumber(nthWeekday(year, 11, 4, 4)),
    laborDay: dayNumber(nthWeekday(year, 9, 1, 1)),
  };
  if (marksByYear.size > 64) marksByYear.clear();
  marksByYear.set(year, found);
  return found;
}

const own = (day: VerseDay): VerseSlot => ({ kind: "day", day });
const pool = (name: VersePool, start: number): VerseSlot => ({ kind: "pool", pool: name, start });
const isEven = (day: number) => ((day % 2) + 2) % 2 === 0;
/** Every other day: the season on even day numbers, `other` (the general list unless given) on odd ones. */
const everyOther = (day: number, name: VersePool, start: number, other: VerseSlot = { kind: "general" }): VerseSlot =>
  isEven(day) ? pool(name, start) : other;

const FROM_EASTER: ReadonlyMap<number, VerseDay> = new Map([
  [-46, "ashWednesday"], [-7, "palmSunday"], [-3, "maundyThursday"], [-2, "goodFriday"], [-1, "holySaturday"],
  [0, "easterDay"], [39, "ascensionDay"], [49, "pentecost"],
]);

/** What a day number is (see the top of this file). */
export function verseSlot(day: number): VerseSlot {
  if (!Number.isFinite(day)) return { kind: "general" };
  const date = dateOfDay(day);
  const year = Number(date.slice(0, 4)), month = Number(date.slice(5, 7)), monthDay = month * 100 + Number(date.slice(8, 10));
  const on = (md: number, y = year) => dayNumber(`${String(y).padStart(4, "0")}-${String(Math.floor(md / 100)).padStart(2, "0")}-${String(md % 100).padStart(2, "0")}`);
  const at = marks(year);
  const fromEaster = day - at.easter;

  // 1. Days with their own verse. The Church year comes first: an Ash Wednesday on Feb 14 is Ash Wednesday, and a
  //    Pentecost on Mother's Day is Pentecost.
  if (monthDay === 1224) return own("christmasEve");
  if (monthDay === 1225) return own("christmasDay");
  if (monthDay === 101) return own("newYearsDay");
  if (monthDay === 106) return own("epiphany");
  const feast = FROM_EASTER.get(fromEaster);
  if (feast) return own(feast);
  if (monthDay === 214) return own("valentinesDay");
  if (day === at.mothersDay) return own("mothersDay");
  if (day === at.fathersDay) return own("fathersDay");
  if (day === at.thanksgiving) return own("thanksgivingDay");

  // 2–3. Seasons with their own pool.
  if (fromEaster >= -6 && fromEaster <= -4) return pool("holyWeek", at.easter - 6);
  if (fromEaster >= -45 && fromEaster <= -8) return everyOther(day, "lent", at.easter - 45);
  if (fromEaster >= 1 && fromEaster <= 48) return everyOther(day, "eastertide", at.easter + 1);
  if (day >= at.thanksgiving - 4 && day <= at.thanksgiving + 2) return pool("thanksgiving", at.thanksgiving - 4);
  if (month >= 11 && day >= at.advent && monthDay <= 1216) return pool("advent", at.advent);
  if (monthDay >= 1217 && monthDay <= 1223) return pool("adventLastWeek", on(1217));
  if (monthDay >= 1226) return pool("christmas", on(1226));
  if (monthDay >= 102 && monthDay <= 105) return everyOther(day, "christmas", on(1226, year - 1), pool("newYear", on(102)));
  if (day >= at.laborDay + 1 && day <= at.laborDay + 4) return pool("backToSchool", at.laborDay + 1);

  // 4. Ordinary days: the season of the year every other day. Winter runs Dec 1 to the end of February.
  if (month === 12) return everyOther(day, "winter", on(1201));
  if (month <= 2) return everyOther(day, "winter", on(1201, year - 1));
  if (month <= 5) return everyOther(day, "spring", on(301));
  if (month <= 8) return everyOther(day, "summer", on(601));
  return everyOther(day, "fall", on(901));
}

/** A date's plan: its slot, and for a pool how many earlier days of the same season drew from it. */
export function versePlan(date: string): VersePlan {
  const day = dayNumber(date);
  const slot = verseSlot(day);
  if (slot.kind !== "pool") return slot;
  let use = 0;
  for (let earlier = slot.start; earlier < day; earlier++) {
    const before = verseSlot(earlier);
    if (before.kind === "pool" && before.pool === slot.pool && before.start === slot.start) use++;
  }
  return { ...slot, use };
}

/** Which of a pool's verses a season's `use`th day shows: walked in order, each year starting further on. */
export function poolIndex(name: VersePool, start: number, use: number, size: number): number {
  if (size <= 0) return 0;
  const year = Number(dateOfDay(start).slice(0, 4));
  const offset = (((year * SEASON_USES_MAX[name]) % size) + size) % size;
  return (offset + use) % size;
}
