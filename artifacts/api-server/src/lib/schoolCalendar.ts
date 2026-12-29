// The kids' school calendar (Settings → Calendar & weather → School calendar):
// which days there's no school, a late start or an early release. Pure (no
// database, no network), so it can be unit tested; lib/schoolCalendars.ts
// fetches and stores. Event titles are only read here, never kept: what
// leaves this file is dates and kinds (and a rotation day's number, 1–6).

import ical, { type VEvent } from "node-ical";
import { addMaintenanceDays, dateInMaintenanceTimeZone } from "./maintenanceDates";
import { MAX_REPEATS_EXPANDED, tooFrequent, tooManyExdates } from "./icalRepeats";

export { tooFrequent };

export type SchoolDayKind = "off" | "late" | "early";

/** Why there's no school, as one of these words (never the title): the wall screen's family news picks lines that fit. The wall screen has the same rules for the family calendar (home-hub-web components/kiosk/kioskSchool.ts). */
export type DayOffReason = "winter" | "spring" | "summer" | "break" | "holiday" | "teacher" | "snow";
/** The reason a "no school" title gives, or null: only words that leave no doubt. */
export function dayOffReason(title: string): DayOffReason | null {
  // "Spring holiday" is one day; "spring holidays" are the break.
  const time = String.raw`[- ]?(?:holiday )?(?:break|vacation|recess|holidays)\b`;
  // A day kept in case of snow, or given back for one, isn't a snow day.
  if (/\bsnow day\b/i.test(title) && !/\b(?:if|unless|built[- ]?in|make[- ]?up|potential|possible|possibly|tentative|maybe|may be|contingency|reserved?|bank(?:ed)?|unused|extra|backup)\b|\?/i.test(title)) return "snow";
  if (new RegExp(String.raw`(?<!mid[- ]?)\b(?:winter|christmas)${time}`, "i").test(title)) return "winter";
  if (new RegExp(String.raw`\b(?:spring|easter)${time}`, "i").test(title)) return "spring";
  if (new RegExp(String.raw`\bsummer${time}`, "i").test(title)) return "summer";
  if (new RegExp(String.raw`\b(?:mid-?winter|fall|autumn|thanksgiving|holiday|february|mid-?term|semester)${time}`, "i").test(title)) return "break";
  if (/\bteachers?['’]? (?:work|prep|planning|in-?service|workshop|development|professional|duty|records|day)|\bstaff (?:development|work|in-?service)\b|\bprofessional (?:development|learning)\b|\b(?:pd|p\.d\.) day\b|\bworkshop day\b/i.test(title)) return "teacher";
  if (/\b(?:labor|memorial|presidents'?|president's|independence|new year'?s|christmas|thanksgiving|veterans'?|indigenous peoples'?|columbus) day\b|\bmartin luther king\b|\bmlk\b|\bjuneteenth\b|\bgood friday\b|\b(?:school|winter|spring|easter|christmas|summer|fall|autumn|thanksgiving|february) holiday\b/i.test(title)) return "holiday";
  return null;
}
const DAY_OFF_REASONS: readonly DayOffReason[] = ["winter", "spring", "summer", "break", "holiday", "teacher", "snow"];

/**
 * One school calendar event that matters, with its title already dropped.
 * `first`/`last` are the first and last day of a school year (the summer
 * between them is off).
 */
export interface SchoolMark {
  kind: SchoolDayKind | "first" | "last" | "rotation";
  allDay: boolean;
  /** YYYY-MM-DD for all-day events, else an ISO timestamp. */
  start: string;
  /** Exclusive, like iCal's DTEND. Null when the event has none. */
  end: string | null;
  /** "HH:MM" said in the title ("Early release at 1:15"), else the event's own start for a timed one. */
  time: string | null;
  /** "2 hour late start" → 120. */
  delayMinutes: number | null;
  /** A "rotation" mark's day, 1–6 ("Day 3"). Absent on every other kind. */
  rotationDay?: number;
  /** An "off" mark's reason, when its title gives one. */
  reason?: DayOffReason;
}

/** What the wall screen gets: a weekday with no school (and one fixed word for why, when known), a late start or an early release. Nothing else. */
export interface SchoolDay {
  date: string;
  kind: SchoolDayKind;
  time: string | null;
  delayMinutes: number | null;
  reason?: DayOffReason;
}

export const MAX_SCHOOL_MARKS = 600;
/** VEVENTs looked at per calendar; district calendars carry every game and concert too. */
const MAX_EVENTS_SCANNED = 8_000;
const MAX_INSTANCES_PER_EVENT = 120;
/** How far back events are read (so a "last day of school" before today still starts the summer) and ahead. */
export const MARKS_PAST_DAYS = 150;
export const MARKS_AHEAD_DAYS = 400;
/** The longest gap between a last and a first day of school counted as summer. */
const MAX_SUMMER_DAYS = 120;

// ---------------------------------------------------------------------------
// Reading a title

/** Only part of the school is off: kindergarten, preschool, some grades. Not a day off for everyone. */
const PARTIAL = /\b(kindergarten|kinder|preschool|pre-?k|ecfe|ece|early childhood|seniors?|grades? ?\d|\d(st|nd|rd|th) grade|middle school only|high school only|elementary only)\b/i;
const ALL_GRADES = /\bk ?[-–] ?12\b|\ball (grades|students|schools)\b/i;
/** Days that look like days off but are school days. */
// (Rotation days are read by rotationDayInTitle below, never by these.)
const NOT_OFF = /\bmake[- ]?up\b|\b(school|classes) (is |are )?in session\b/i;

/** "No School (snow make-up day if needed)": off, unless the school says it needs the day. */
const OFF_UNLESS_NEEDED = /\bno (school|classes)\b.*\b(if|as|when) (needed|necessary|required|used)\b/i;

const DAY_OFF = new RegExp([
  String.raw`\bno school\b`, String.raw`\bno classes\b`, String.raw`\bno students\b`, String.raw`\bnon[- ]?student day\b`,
  String.raw`\bschools? (is |are )?closed\b`, String.raw`\bschool closure\b`, String.raw`\bclosed for\b`,
  String.raw`\b(winter|spring|christmas|holiday|thanksgiving|fall|autumn|mid-?winter|summer|february|mid-?term|easter|semester) (break|vacation|recess|holidays?)\b`,
  String.raw`\bteacher (work|prep|planning|in-?service|workshop|development|professional|duty|records)`, String.raw`\bstaff (development|work|in-?service)\b`,
  String.raw`\bprofessional (development|learning) day\b`, String.raw`\b(pd|p\.d\.) day\b`, String.raw`\bworkshop day\b`,
  String.raw`\bnon[- ]?school day\b`, String.raw`\bsnow day\b`, String.raw`\bweather (day|closure|cancellation)\b`,
  String.raw`\be-?learning day\b`, String.raw`\bdistance learning day\b`, String.raw`\bschool holiday\b`,
  String.raw`\b(labor|memorial|presidents'?|president's|independence|new year'?s|christmas|thanksgiving) day\b`,
  String.raw`\bmartin luther king\b`, String.raw`\bmlk\b`, String.raw`\bjuneteenth\b`, String.raw`\bgood friday\b`,
].join("|"), "i");

/**
 * Whether a title really says there's no school. A day kept in case of snow ("Snow Day if needed", "Possible
 * Snow Day") is a school day until the school says otherwise; "No School - Snow Day if needed" is still off.
 */
export function saysDayOff(title: string): boolean {
  const incase = /\b(?:if|as|when) (?:needed|necessary|required|used)\b|\b(?:possible|possibly|potential|potentially|tentative|tentatively|maybe|may be|contingency|make[- ]?up)\b|\bday\s*\?/i.test(title);
  return DAY_OFF.test(incase ? title.replace(/\b(?:snow|weather|e-?learning|distance learning) days?\b/gi, " ") : title);
}

const LATE = /\blate[- ]?start\b|\bdelayed (start|opening)\b|\blate arrival\b|\b(\d+(\.\d+)?|one|two|three)[- ]?(hours?|hrs?)[- ]?(late|delay(ed)?)\b/i;
const EARLY = /\bearly (release|dismissal|out|out day)\b|\bhalf[- ]?day\b|\b(1\/2|½)[- ]?day\b|\bshortened day\b|\bearly (school )?closing\b/i;
const FIRST = /\bfirst day (of|for) (school|students|classes|the school year|grades? (k|1)[- –]?12)\b/i;
const LAST = /\blast day (of|for) (school|students|classes|the school year|grades? (k|1)[- –]?12)\b/i;
const STAFF_ONLY = /\b(teachers?|staff)\b/i;

const NUMBER_WORDS: Record<string, number> = { one: 1, two: 2, three: 3 };

/** "1:15 pm", "10:10am", "1 pm", or a bare "1:15" (school hours: 7–11 is morning, 12–6 afternoon). */
export function timeInTitle(title: string): string | null {
  const match = /\b(\d{1,2})(?::([0-5]\d))?\s*(a\.?m\.?|p\.?m\.?)?(?![\d:])/gi;
  for (const found of title.matchAll(match)) {
    const [, hourText, minuteText, meridiem] = found;
    if (!minuteText && !meridiem) continue;
    let hour = Number(hourText);
    if (hour < 1 || hour > 12) continue;
    const pm = meridiem ? /^p/i.test(meridiem) : hour >= 12 || hour <= 6;
    if (pm && hour !== 12) hour += 12;
    if (!pm && hour === 12) hour = 0;
    return `${String(hour).padStart(2, "0")}:${minuteText ?? "00"}`;
  }
  return null;
}

/** "2 hour late start", "two-hour delay", "90 minute late start" → minutes. */
export function delayInTitle(title: string): number | null {
  const found = /\b(\d+(?:\.\d+)?|one|two|three)[- ]?(hours?|hrs?|minutes?|mins?)\b/i.exec(title);
  if (!found) return null;
  const amount = NUMBER_WORDS[found[1].toLowerCase()] ?? Number(found[1]);
  const minutes = Math.round(/^h/i.test(found[2]) ? amount * 60 : amount);
  return minutes > 0 && minutes <= 240 ? minutes : null;
}

// ---------------------------------------------------------------------------
// The rotation day (Minnetonka's elementary "Day 1" to "Day 6"; owner, 2026-12-16)

/** The longest rotation a title may name. */
export const ROTATION_DAYS = 6;
/** Words allowed around "Day N" in a rotation title. Anything else ("Field Day 3", "Day 3 of camp") isn't one. */
const ROTATION_WORDS = new Set([
  "elementary", "elem", "es", "k", "5", "k5", "rotation", "rotating", "specials", "special", "specialist", "specialists",
  "schedule", "cycle", "school", "all", "schools", "letter",
]);
/** Rotation marks are kept only this far back and ahead, so they never crowd days off out of MAX_SCHOOL_MARKS. */
export const ROTATION_PAST_DAYS = 21;
export const ROTATION_AHEAD_DAYS = 35;
const MAX_ROTATION_MARKS = 80;

/**
 * "Day 3", "Elementary Day 3", "Day 3 (Rotation)", "Specials: Day 3" → 3. A narrow, fixed reading: the title
 * must be "Day" and one number 1–6 plus only words from ROTATION_WORDS. The title itself is never kept.
 */
export function rotationDayInTitle(raw: string): number | null {
  const words = raw.toLowerCase().replace(/[()[\]\-–—:|·,./]+/g, " ").replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  if (words.length === 0 || words.length > 6) return null;
  let found: number | null = null;
  for (let i = 0; i < words.length; i++) {
    const word = words[i];
    const joined = /^day([1-9]\d*)$/.exec(word);
    if (joined || (word === "day" && /^[1-9]\d*$/.test(words[i + 1] ?? ""))) {
      if (found !== null) return null;
      const day = Number(joined ? joined[1] : words[++i]);
      if (day < 1 || day > ROTATION_DAYS) return null;
      found = day;
      continue;
    }
    if (!ROTATION_WORDS.has(word)) return null;
  }
  return found;
}

/** What a school calendar event's title says about the day (none, one or two of these). */
export function classifySchoolTitle(raw: string): Array<Pick<SchoolMark, "kind" | "time" | "delayMinutes" | "reason">> {
  const title = raw.replace(/\s+/g, " ").trim();
  if (!title) return [];
  const kinds: Array<Pick<SchoolMark, "kind" | "time" | "delayMinutes" | "reason">> = [];
  const studentDay = !STAFF_ONLY.test(title) || /\bstudents?\b/i.test(title);
  if (FIRST.test(title) && studentDay) kinds.push({ kind: "first", time: null, delayMinutes: null });
  if (LAST.test(title) && studentDay) kinds.push({ kind: "last", time: null, delayMinutes: null });
  const partial = PARTIAL.test(title) && !ALL_GRADES.test(title);
  if (partial) return kinds;
  if (LATE.test(title)) {
    kinds.push({ kind: "late", time: timeInTitle(title), delayMinutes: delayInTitle(title) });
  } else if (EARLY.test(title)) {
    kinds.push({ kind: "early", time: timeInTitle(title), delayMinutes: null });
  } else if (saysDayOff(title) && (!NOT_OFF.test(title) || OFF_UNLESS_NEEDED.test(title))) {
    const reason = dayOffReason(title);
    kinds.push({ kind: "off", time: null, delayMinutes: null, ...(reason ? { reason } : {}) });
  }
  return kinds;
}

// ---------------------------------------------------------------------------
// Reading a calendar

function textOf(value: unknown): string {
  if (typeof value === "string") return value;
  const val = (value as { val?: unknown } | null)?.val;
  return typeof val === "string" ? val : "";
}

/** The server's own date for an all-day event (node-ical gives local midnight), as lib/kioskFeeds.ts does. */
function localDateOnly(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

/** True when the text is an iCal calendar (not a web page). */
export function looksLikeIcal(text: string): boolean {
  return text.slice(0, 4096).includes("BEGIN:VCALENDAR");
}

/** True when the text is an HTML page, so Settings can say "that's a web page". */
export function looksLikeWebPage(text: string): boolean {
  return /^\s*(<!doctype html|<html|<head|<body|<\?xml[^>]*>\s*<html)/i.test(text.slice(0, 1024));
}

/**
 * The marks in an iCal calendar, from MARKS_PAST_DAYS back to MARKS_AHEAD_DAYS
 * ahead of `now`. The timed events' own times are read in `timeZone` later
 * (see schoolDaysFrom); here they stay ISO timestamps.
 */
export function parseSchoolCalendar(text: string, now = new Date()): SchoolMark[] {
  const from = new Date(now.getTime() - MARKS_PAST_DAYS * 86_400_000);
  const to = new Date(now.getTime() + MARKS_AHEAD_DAYS * 86_400_000);
  const parsed = ical.parseICS(text);
  const marks: SchoolMark[] = [];
  const rotations: SchoolMark[] = [];
  const rotationFrom = new Date(now.getTime() - ROTATION_PAST_DAYS * 86_400_000);
  const rotationTo = new Date(now.getTime() + ROTATION_AHEAD_DAYS * 86_400_000);
  let scanned = 0;
  let expanded = 0;
  for (const item of Object.values(parsed)) {
    if (!item || item.type !== "VEVENT") continue;
    if (++scanned > MAX_EVENTS_SCANNED || marks.length >= MAX_SCHOOL_MARKS) break;
    const event = item as VEvent;
    if (tooFrequent(event) || tooManyExdates(event)) continue;
    // Cancelled events and free-busy blocks say nothing about school.
    if (String((event as { status?: unknown }).status ?? "").toUpperCase() === "CANCELLED") continue;
    const title = textOf(event.summary);
    const rotation = rotationDayInTitle(title);
    const kinds = rotation !== null ? [] : classifySchoolTitle(title);
    if (rotation !== null) {
      if (rotations.length >= MAX_ROTATION_MARKS || event.rrule) continue;
      const start = event.start as Date | undefined;
      if (!(start instanceof Date) || Number.isNaN(start.getTime()) || start < rotationFrom || start > rotationTo) continue;
      const allDay = event.datetype === "date";
      rotations.push({ kind: "rotation", allDay, start: allDay ? localDateOnly(start) : start.toISOString(), end: null, time: null, delayMinutes: null, rotationDay: rotation });
      continue;
    }
    if (kinds.length === 0) continue;
    if (event.rrule && ++expanded > MAX_REPEATS_EXPANDED) continue;
    const instances = event.rrule
      ? ical.expandRecurringEvent(event, { from, to }).slice(0, MAX_INSTANCES_PER_EVENT)
      : [{ start: event.start, end: event.end, isFullDay: event.datetype === "date" }];
    for (const instance of instances) {
      const start = instance.start as Date | undefined;
      if (!(start instanceof Date) || Number.isNaN(start.getTime()) || start > to) continue;
      const rawEnd = instance.end as Date | undefined;
      const end = rawEnd instanceof Date && !Number.isNaN(rawEnd.getTime()) ? rawEnd : null;
      if ((end ?? start) < from) continue;
      const allDay = Boolean((instance as { isFullDay?: boolean }).isFullDay);
      for (const kind of kinds) {
        if (marks.length >= MAX_SCHOOL_MARKS) break;
        marks.push({
          kind: kind.kind,
          allDay,
          start: allDay ? localDateOnly(start) : start.toISOString(),
          end: end ? (allDay ? localDateOnly(end) : end.toISOString()) : null,
          time: kind.time,
          delayMinutes: kind.delayMinutes,
          ...(kind.reason ? { reason: kind.reason } : {}),
        });
      }
    }
  }
  return [...marks, ...rotations];
}

/** A mark as read back from storage, or null if it isn't one. */
export function cleanMark(value: unknown): SchoolMark | null {
  const mark = value as Partial<SchoolMark> | null;
  if (!mark || typeof mark !== "object") return null;
  if (!["off", "late", "early", "first", "last", "rotation"].includes(mark.kind as string)) return null;
  const rotationDay = mark.kind === "rotation" ? mark.rotationDay : undefined;
  if (mark.kind === "rotation" && !(Number.isInteger(rotationDay) && rotationDay! >= 1 && rotationDay! <= ROTATION_DAYS)) return null;
  if (typeof mark.start !== "string" || (mark.end !== null && typeof mark.end !== "string")) return null;
  return {
    kind: mark.kind as SchoolMark["kind"],
    allDay: mark.allDay === true,
    start: mark.start.slice(0, 40),
    end: mark.end ? mark.end.slice(0, 40) : null,
    time: typeof mark.time === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(mark.time) ? mark.time : null,
    delayMinutes: Number.isInteger(mark.delayMinutes) && mark.delayMinutes! > 0 && mark.delayMinutes! <= 240 ? mark.delayMinutes! : null,
    ...(rotationDay !== undefined ? { rotationDay } : {}),
    ...(mark.kind === "off" && DAY_OFF_REASONS.includes(mark.reason!) ? { reason: mark.reason } : {}),
  };
}

// ---------------------------------------------------------------------------
// Days

function isWeekday(dateOnly: string): boolean {
  const day = new Date(`${dateOnly}T12:00:00Z`).getUTCDay();
  return day !== 0 && day !== 6;
}

function timeIn(timeZone: string, iso: string): string | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-US", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(date);
  const hour = parts.find(part => part.type === "hour")?.value;
  const minute = parts.find(part => part.type === "minute")?.value;
  return hour && minute ? `${hour}:${minute}` : null;
}

/** The household-local dates a mark covers (first and last, inclusive). */
function markDates(mark: SchoolMark, timeZone: string): { first: string; last: string } | null {
  if (mark.allDay) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(mark.start)) return null;
    const last = mark.end && /^\d{4}-\d{2}-\d{2}$/.test(mark.end) && mark.end > mark.start ? addMaintenanceDays(mark.end, -1) : mark.start;
    return { first: mark.start, last };
  }
  const start = new Date(mark.start);
  if (Number.isNaN(start.getTime())) return null;
  const first = dateInMaintenanceTimeZone(timeZone, start);
  const end = mark.end ? new Date(mark.end) : null;
  // An event ending at midnight doesn't take in the next day.
  const last = end && !Number.isNaN(end.getTime()) && end > start ? dateInMaintenanceTimeZone(timeZone, new Date(end.getTime() - 1)) : first;
  return { first, last: last < first ? first : last };
}

/**
 * The weekdays from `from` to `to` (household-local, inclusive) with no
 * school, a late start or an early release. A day off beats a late start,
 * which beats an early release. A last day of school and the next first day
 * (within MAX_SUMMER_DAYS) make the weekdays between them off.
 */
export function schoolDaysFrom(marks: SchoolMark[], timeZone: string, from: string, to: string): SchoolDay[] {
  const byDate = new Map<string, SchoolDay>();
  const rank: Record<SchoolDayKind, number> = { off: 3, late: 2, early: 1 };
  const put = (date: string, day: SchoolDay) => {
    if (date < from || date > to || !isWeekday(date)) return;
    const current = byDate.get(date);
    if (!current || rank[day.kind] > rank[current.kind] || (day.kind === current.kind && day.reason && !current.reason)) byDate.set(date, day);
  };
  const firsts: string[] = [];
  const lasts: string[] = [];
  for (const mark of marks) {
    const dates = markDates(mark, timeZone);
    if (!dates) continue;
    if (mark.kind === "first") { firsts.push(dates.first); continue; }
    if (mark.kind === "last") { lasts.push(dates.last); continue; }
    if (mark.kind === "rotation") continue;
    // A long timed "Late start" block shouldn't take a week; cap any span at 6 weeks.
    const last = dates.last > addMaintenanceDays(dates.first, 42) ? addMaintenanceDays(dates.first, 42) : dates.last;
    const time = mark.time ?? (!mark.allDay && mark.kind !== "off" ? timeIn(timeZone, mark.start) : null);
    for (let date = dates.first; date <= last; date = addMaintenanceDays(date, 1)) {
      if (date > to) break;
      put(date, { date, kind: mark.kind, time: mark.kind === "off" ? null : time, delayMinutes: mark.kind === "late" ? mark.delayMinutes : null, ...(mark.kind === "off" && mark.reason ? { reason: mark.reason } : {}) });
    }
  }
  firsts.sort();
  for (const lastDay of [...new Set(lasts)]) {
    const next = firsts.find(first => first > lastDay);
    if (!next) continue;
    const limit = addMaintenanceDays(lastDay, MAX_SUMMER_DAYS);
    if (next > limit) continue;
    for (let date = addMaintenanceDays(lastDay, 1); date < next; date = addMaintenanceDays(date, 1)) {
      if (date > to) break;
      if (date >= from) put(date, { date, kind: "off", time: null, delayMinutes: null, reason: "summer" });
    }
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Several school calendars (a kid each) as one list: a day is off only when
 * every calendar says so (someone still has school otherwise), and a late
 * start or early release counts only when no calendar has an ordinary day.
 */
export function combineSchoolDays(calendars: SchoolDay[][]): SchoolDay[] {
  if (calendars.length === 0) return [];
  if (calendars.length === 1) return calendars[0];
  const maps = calendars.map(days => new Map(days.map(day => [day.date, day])));
  const dates = [...new Set(calendars.flat().map(day => day.date))].sort();
  return dates.flatMap(date => {
    const entries = maps.map(map => map.get(date));
    if (entries.some(entry => !entry)) return [];
    const list = entries as SchoolDay[];
    if (list.every(entry => entry.kind === "off")) {
      // Two schools can be off for two reasons: then it's just a day off.
      const { reason, ...off } = list[0];
      return [reason && list.every(entry => entry.reason === reason) ? { ...off, reason } : off];
    }
    return [list.find(entry => entry.kind === "late") ?? list.find(entry => entry.kind !== "off")!];
  });
}

/** Whether `date` (household-local) has school by the calendars, and what kind of day. Weekends: no school. */
export function schoolDayOn(days: SchoolDay[] | null, date: string): { school: boolean; day: SchoolDay | null } {
  if (!isWeekday(date)) return { school: false, day: null };
  const day = days?.find(entry => entry.date === date) ?? null;
  return { school: day?.kind !== "off", day };
}

export interface SchoolDayRange { kind: SchoolDayKind; from: string; to: string; time: string | null; delayMinutes: number | null }

/**
 * For Settings' preview: runs of the same kind next to each other (a weekend
 * in between doesn't break a run, so a two-week break is one line).
 */
export function schoolDayRanges(days: SchoolDay[]): SchoolDayRange[] {
  const ranges: SchoolDayRange[] = [];
  for (const day of days) {
    const last = ranges[ranges.length - 1];
    const adjacent = last && last.kind === day.kind && last.time === day.time && last.delayMinutes === day.delayMinutes
      && nextWeekday(last.to) === day.date;
    if (adjacent) last.to = day.date;
    else ranges.push({ kind: day.kind, from: day.date, to: day.date, time: day.time, delayMinutes: day.delayMinutes });
  }
  return ranges;
}

function nextWeekday(dateOnly: string): string {
  let next = addMaintenanceDays(dateOnly, 1);
  while (!isWeekday(next)) next = addMaintenanceDays(next, 1);
  return next;
}

// ---------------------------------------------------------------------------
// Voice: "is there school tomorrow?"

/**
 * Asked whether there's school ("is there school tomorrow", "do we have
 * school today", "is tomorrow a late start"), not about school lunch. Text is
 * already normalized (lowercase, no punctuation) by lib/voiceCommands.ts.
 */
export const SCHOOL_DAY_PHRASE = new RegExp([
  String.raw`^(is|are|will) (there|we|they|the kids|kids)( be| having| have)?( any)? (school|no school)\b(?! lunch)`,
  String.raw`^(do|does|will|did) (we|they|i|you|the kids|kids|[a-z]+) (have|has|got)( any)? (school|no school)\b(?! lunch)`,
  String.raw`^(is|will) (it|today|tomorrow)( be)? an? (school day|snow day|day off|late start|early release|early dismissal)\b`,
  String.raw`^(is|will) (there|it) (be )?an? (late start|early release|early dismissal|snow day)\b`,
  String.raw`^(any )?(school|no school) (today|tomorrow)$`,
].join("|"));

/** Words a school-day question may use and still get the free answer. */
export const SCHOOL_DAY_WORDS = new Set(["school", "no", "any", "a", "an", "be", "will", "it", "they", "kids", "day", "off", "snow", "late", "start", "early", "release", "dismissal", "having", "got", "did", "does", "you", "i"]);

const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function spokenTime(time: string): string {
  const [hour, minute] = time.split(":").map(Number);
  return `${hour % 12 || 12}${minute ? `:${String(minute).padStart(2, "0")}` : ""} ${hour < 12 ? "AM" : "PM"}`;
}

/** The free spoken answer. `days` null = no school calendar set up (weekends are still answered). */
export function schoolDayReply(days: SchoolDay[] | null, date: string, day: "today" | "tomorrow"): string {
  const when = day;
  const weekday = WEEKDAY_NAMES[new Date(`${date}T12:00:00Z`).getUTCDay()];
  if (!isWeekday(date)) return `No school ${when}, it's ${weekday}.`;
  if (days === null) return "I don't have the school calendar. A parent can add it in Settings, under Calendar & weather.";
  const { school, day: info } = schoolDayOn(days, date);
  if (!school) return `No school ${when}.`;
  if (info?.kind === "late") {
    const detail = info.delayMinutes ? ` (${info.delayMinutes % 60 === 0 ? `${info.delayMinutes / 60} hour${info.delayMinutes === 60 ? "" : "s"}` : `${info.delayMinutes} minutes`})` : info.time ? `, starting at ${spokenTime(info.time)}` : "";
    return `Yes, school ${when}, but it's a late start${detail}.`;
  }
  if (info?.kind === "early") return `Yes, school ${when}, with early release${info.time ? ` at ${spokenTime(info.time)}` : ""}.`;
  return `Yes, there's school ${when}.`;
}

// ---------------------------------------------------------------------------
// Rotation days

export interface RotationDay { date: string; day: number }

/** The household-local dates from `from` to `to` that a calendar names a rotation day for. */
export function rotationDaysFrom(marks: SchoolMark[], timeZone: string, from: string, to: string): RotationDay[] {
  const byDate = new Map<string, number | null>();
  for (const mark of marks) {
    if (mark.kind !== "rotation" || !mark.rotationDay) continue;
    const dates = markDates({ ...mark, end: null }, timeZone);
    if (!dates || dates.first < from || dates.first > to || !isWeekday(dates.first)) continue;
    const had = byDate.get(dates.first);
    // Two different days on one date: the calendar can't be trusted for it.
    byDate.set(dates.first, had === undefined || had === mark.rotationDay ? mark.rotationDay : null);
  }
  return [...byDate].filter((entry): entry is [string, number] => entry[1] !== null)
    .map(([date, day]) => ({ date, day })).sort((a, b) => a.date.localeCompare(b.date));
}

/** Several calendars' rotation days as one list: a date where they disagree is left out. */
export function combineRotationDays(calendars: RotationDay[][]): RotationDay[] {
  const byDate = new Map<string, number | null>();
  for (const day of calendars.flat()) {
    const had = byDate.get(day.date);
    byDate.set(day.date, had === undefined || had === day.day ? day.day : null);
  }
  return [...byDate].filter((entry): entry is [string, number] => entry[1] !== null)
    .map(([date, day]) => ({ date, day })).sort((a, b) => a.date.localeCompare(b.date));
}
