// What the server knows about today for a morning routine's window
// (lib/routineWindowRules.ts): whether it's a school day, today's first kids'
// Hatch wake-up, and the minute on the screen's clock.
//
// The school day: the server's own verdict (a weekday, not a day off on the
// school calendar, not Calendar's one-tap "No school today":
// `homeTodaySchoolDay`), and the wall screen's when it sends one (its
// isSchoolDay also reads the family calendar's "no school" events, which the
// server doesn't load here). Either saying no school makes it a day off; a
// screen claiming a school day can't make one (nothing about a school day
// opens more than a day off would, except earlier ticks before the bus).
//
// Hatch: the same cached read as the School morning view's
// (`hatchWakeToday`: a copy up to 6 hours old, 1.5 s at most, 15 minutes'
// hold after a failure), so no more calls to Hatch.

import { homeTodaySchoolDay } from "./kidHomeToday";
import type { RoutineMoment } from "./kidRoutines";
import { hatchWakeToday } from "./schoolMorningSettings";

/** Minutes since midnight on the clock of `timeZone`. */
export function minuteInZone(timeZone: string, now = new Date()): number {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  const hour = Number(parts.find(part => part.type === "hour")?.value ?? 0);
  const minute = Number(parts.find(part => part.type === "minute")?.value ?? 0);
  return hour * 60 + minute;
}

function isWeekday(today: string): boolean {
  const day = new Date(`${today}T12:00:00Z`).getUTCDay();
  return day >= 1 && day <= 5;
}

/**
 * The server's school-day verdict combined with the screen's (`claim`: true,
 * false, or anything else for "didn't say"). If the server can't read its own,
 * a weekday counts as a school day, as the screen's rule does.
 */
export async function routineSchoolDay(householdId: number, timeZone: string, today: string, claim: unknown): Promise<boolean> {
  const server = await homeTodaySchoolDay(householdId, timeZone, today).catch(() => isWeekday(today));
  return server && claim !== false;
}

/** Today's first kids' Hatch wake-up ("HH:MM") or null; never throws. */
export function routineHatchWake(householdId: number, today: string): Promise<string | null> {
  return hatchWakeToday(householdId, today).catch(() => null);
}

/**
 * Everything a tick or a Start is checked against. Hatch is read only when it
 * can matter (`needsHatch`: a morning routine on a day off).
 */
export async function routineMoment(input: {
  householdId: number; timeZone: string; today: string; claim: unknown; morning: boolean; now?: Date;
}): Promise<RoutineMoment> {
  const minute = minuteInZone(input.timeZone, input.now);
  if (!input.morning) return { minute, schoolDay: true, hatchWake: null };
  const schoolDay = await routineSchoolDay(input.householdId, input.timeZone, input.today, input.claim);
  // On a school day the Hatch only moves the opening earlier, and the server takes a school
  // morning's ticks from three hours before the set start anyway (tickAllowedAt), so it isn't read.
  const hatchWake = schoolDay ? null : await routineHatchWake(input.householdId, input.today);
  return { minute, schoolDay, hatchWake };
}
