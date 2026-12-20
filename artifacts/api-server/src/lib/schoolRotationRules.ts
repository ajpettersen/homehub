// The school rotation day's rules (pure, for test/school-rotation.test.ts; storage in lib/schoolRotation.ts).
// The school rotation day ("Day 3" of Minnetonka's elementary 1–6 cycle;
// owner, 2026-12-16), for the wall screen's School morning view and School
// today card. Two sources, in order:
//
//   1. A school calendar that names it: an all-day "Day 3" event
//      (lib/schoolCalendar.ts rotationDayInTitle; only the number is kept,
//      never the title).
//   2. Else a parent's "today is Day N" (Settings → Calendar & weather →
//      School, table kiosk_school_rotation): the server counts school days on
//      from that date, skipping weekends and the school calendars' days off
//      (an off day doesn't use a number). The anchor is moved forward on its
//      own once it's old, so the count never reaches past what the school
//      calendar remembers (MARKS_PAST_DAYS).
//
// A day that isn't a school day has no rotation day.

import { addMaintenanceDays } from "./maintenanceDates";
import { ROTATION_DAYS, type RotationDay, type SchoolDay } from "./schoolCalendar";

/** An anchor older than this moves to today (well inside the 150 days of marks the school calendar keeps). */
export const ANCHOR_MOVE_AFTER_DAYS = 60;
/** The count never walks further than this (a forgotten anchor from years ago means nothing). */
export const MAX_COUNT_DAYS = 140;

export interface RotationAnchor { date: string; day: number }

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const isWeekday = (date: string) => { const day = new Date(`${date}T12:00:00Z`).getUTCDay(); return day !== 0 && day !== 6; };

/** Whether `date` has school: a weekday the school calendars don't mark off. */
export function hasSchool(date: string, offDays: ReadonlySet<string>): boolean {
  return isWeekday(date) && !offDays.has(date);
}

/**
 * The rotation day on `date`, counted from the anchor (forwards or backwards) over school days only. Null on a
 * day without school, a bad anchor, or one further than MAX_COUNT_DAYS away.
 */
export function rotationByCount(anchor: RotationAnchor, date: string, offDays: ReadonlySet<string>, cycle = ROTATION_DAYS): number | null {
  if (!DATE.test(anchor.date) || !DATE.test(date) || !Number.isInteger(anchor.day) || anchor.day < 1 || anchor.day > cycle) return null;
  if (!hasSchool(date, offDays)) return null;
  const forward = date >= anchor.date;
  let steps = 0;
  let walked = 0;
  for (let at = anchor.date; at !== date; at = addMaintenanceDays(at, forward ? 1 : -1)) {
    if (++walked > MAX_COUNT_DAYS) return null;
    // Moving forward, every school day after the anchor uses the next number; moving back, every school day
    // before it used the previous one.
    const next = addMaintenanceDays(at, forward ? 1 : -1);
    if (forward ? hasSchool(next, offDays) : hasSchool(at, offDays)) steps += forward ? 1 : -1;
  }
  const index = ((anchor.day - 1 + steps) % cycle + cycle) % cycle;
  return index + 1;
}

/** The school calendars' days off as a set (only "off": a late start or early release is still a school day). */
export function offDaysOf(days: SchoolDay[] | null): Set<string> {
  return new Set((days ?? []).filter(day => day.kind === "off").map(day => day.date));
}

/** Today's rotation day: the calendar's, else the anchor's count. */
export function rotationFor(date: string, input: { calendar: RotationDay[]; anchor: RotationAnchor | null; offDays: ReadonlySet<string> }): { day: number; source: "calendar" | "count" } | null {
  const named = input.calendar.find(entry => entry.date === date);
  if (named) return { day: named.day, source: "calendar" };
  if (!input.anchor) return null;
  const day = rotationByCount(input.anchor, date, input.offDays);
  return day === null ? null : { day, source: "count" };
}

/**
 * The rotation day on a date for reminders that repeat on rotation days: only on a school day (a weekday the
 * school calendars don't mark off, the same rule the count uses), the calendar's "Day N", else the anchor's count.
 * Null when it isn't a school day or nothing says which day it is.
 */
export function rotationOnSchoolDay(date: string, input: { calendar: RotationDay[]; anchor: RotationAnchor | null; offDays: ReadonlySet<string> }): number | null {
  if (!DATE.test(date) || !hasSchool(date, input.offDays)) return null;
  return rotationFor(date, input)?.day ?? null;
}

/**
 * The school's rotation length as a calendar shows it (the app's reminder form offers that many Day chips): its
 * highest Day, once it names at least two rounds' worth of days; else `fallback` (6).
 */
export function rotationCycle(rotation: RotationDay[], fallback: number): number {
  const highest = rotation.reduce((most, entry) => Math.max(most, entry.day), 0);
  return highest >= 2 && rotation.length >= highest * 2 ? highest : fallback;
}

/** Whether the anchor should move to `today` (it's old, and today has a counted day to move to). */
export function anchorShouldMove(anchor: RotationAnchor, today: string): boolean {
  return anchor.date < addMaintenanceDays(today, -ANCHOR_MOVE_AFTER_DAYS);
}

