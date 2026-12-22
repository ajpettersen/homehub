// "Home today": a kid staying home from school (the owner, 2026-12-22). The
// rules, pure, for test/kid-home-today.test.ts; storage is lib/kidHomeToday.ts.
//
// A parent taps "Home today" for one kid in the app. The row is for the
// caller's local date and only the row for today counts, so it ends at the
// household's midnight with no job. For that kid, that day, the wall screen
// drops their school morning, their bus countdown and Home's nag about their
// chores (the screen's own rules, home-hub-web components/kiosk/homeToday.ts);
// the summary carries only their member ids. Homie may say so; voice can never
// set it.

import { addMaintenanceDays, dateInMaintenanceTimeZone } from "./maintenanceDates";
import { followsSchool, schoolTodayState, type DepartureException } from "./departures";

const REGION_ZONES = new Set(typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : []);

/**
 * The caller's own region zone ("America/Chicago"), or null. Unlike the
 * maintenance routes, a missing zone is not "UTC": a US evening is already
 * tomorrow there, so a parent (or Harper's key) leaving it out would set the
 * wrong day. For the same reason only a place's zone counts, never UTC, GMT,
 * `Etc/GMT±N` or an offset like "+14:00" (security review, 2026-12-22: Harper
 * sending "UTC" at 7 PM in Chicago would mark the kid home tomorrow). Returns
 * the zone's canonical name ("US/Central" is America/Chicago).
 */
export function namedTimeZone(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0 || value.length > 100 || /^[+-]/.test(value.trim())) return null;
  let zone: string;
  try {
    zone = new Intl.DateTimeFormat("en-US", { timeZone: value }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
  if (/^[+-]/.test(zone) || /^etc\//i.test(zone)) return null;
  return REGION_ZONES.has(zone) || zone.includes("/") ? zone : null;
}

/** Today on the caller's clock ("2026-12-22"). */
export function homeTodayDate(timeZone: string, now = new Date()): string {
  return dateInMaintenanceTimeZone(timeZone, now);
}

/**
 * The kids home on `today`, by member id. Rows for any other day (yesterday's,
 * or one a parent set from a zone that's already tomorrow) don't count.
 */
export function homeOn(rows: Array<{ memberId: number; onDate: string }>, today: string): number[] {
  return [...new Set(rows.filter(row => row.onDate === today).map(row => row.memberId))].sort((a, b) => a - b);
}

/**
 * Rows from before this day are deleted on the next change: two days of slack,
 * so a parent whose clock is a day behind the screen's never deletes the
 * screen's today.
 */
/**
 * Whether Home today means anything today: only on a school day. A weekend, a
 * day off on the school calendar (`calendarSchoolDay`: `schoolDayOn(...).school`)
 * or Calendar's one-tap "No school today" (today's quick special date on the
 * departures that follow the school calendar, as Calendar → Leaving reads it)
 * isn't one, so nobody is "home from school": the wall screen gets no ids and
 * the app doesn't offer the switch (PM, 2026-12-22).
 */
export function homeTodayCounts(input: {
  calendarSchoolDay: boolean;
  departures: Array<{ id: number; name: string; time: string; days: number; enabled: boolean; exceptions?: DepartureException[] | null }>;
  departureRules: Record<string, boolean> | null | undefined;
  today: string;
}): boolean {
  if (!input.calendarSchoolDay) return false;
  const schoolRun = input.departures
    .filter(departure => followsSchool(departure, input.departureRules))
    .map(departure => ({ ...departure, exceptions: departure.exceptions ?? [] }));
  return schoolTodayState(schoolRun, input.today).kind !== "off";
}

export function pruneBefore(today: string): string {
  return addMaintenanceDays(today, -2);
}

/** The body of PUT /home-today/:memberId: `{ home: true | false }`. */
export function parseHomeTodayChange(body: unknown): { home: boolean } | null {
  const home = (body as { home?: unknown } | null)?.home;
  return typeof home === "boolean" ? { home } : null;
}

/** A member id from the path: a positive whole number. */
export function parseMemberId(value: unknown): number | null {
  if (typeof value !== "string" || !/^[1-9]\d{0,9}$/.test(value)) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) && id <= 2_147_483_647 ? id : null;
}

const firstName = (name: string) => name.trim().split(/\s+/)[0] ?? "";

/**
 * What Homie says: "Holden is home today.", "Holden and Daphne are home
 * today.", "Holden, Brody and Daphne are home today." First names only; null
 * when nobody is.
 */
export function homeTodaySentence(names: string[]): string | null {
  const firsts = names.map(firstName).filter(Boolean);
  if (firsts.length === 0) return null;
  if (firsts.length === 1) return `${firsts[0]} is home today.`;
  return `${firsts.slice(0, -1).join(", ")} and ${firsts[firsts.length - 1]} are home today.`;
}

/**
 * Homie's school-day answer for today, plus who's home: "Yes, there's school
 * today. Holden is home today." Left as it is on a day with no school.
 */
export function withHomeToday(reply: string, names: string[]): string {
  const sentence = homeTodaySentence(names);
  if (!sentence || /^No school\b/.test(reply)) return reply;
  return `${reply} ${sentence}`;
}
