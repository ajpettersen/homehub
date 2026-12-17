import { addMaintenanceDays, dateInMaintenanceTimeZone } from "./maintenanceDates";

// When a checked-off repeating chore is due again, counted in the household's
// own calendar days (never hours, never the server's UTC day):
//   daily (and custom): the next local day, from midnight.
//   weekly: 7 local days after the day it was done (the same weekday next week).
//   biweekly: 14 local days after.
//   monthly: the same day of the next month, or that month's last day when it
//     is shorter (done Jan 31 → due again Feb 28/29).
// A one-off never comes back.
//
// Weekly, biweekly and monthly chores with a due date are different since
// 2026-12-17 (owner: "they should see them all week"): the wall screen lists
// one for the days before it's due (`CHORE_SHOW_AHEAD_DAYS`), so the next
// occurrence keeps the chore's own weekday (`nextScheduledDue`: due Friday,
// done Monday, Friday or late on Saturday, the next one is next Friday) and
// comes back as soon as that window opens, never the same local day it was
// done (`choreReopensOn`). Each check-off moves the due date a whole period
// past the day it was done, so it can't be earned more than once a period.
//
// The zone comes from the caller (the wall screen's or the app's clock), and
// nothing stores the household's own yet. So that a caller can't pick a zone
// whose midnight has just passed and reopen a chore over and over (each new
// check-off earns its points again), two limits apply: only named IANA zones
// count (offsets like "+13:59" are read as UTC), and a chore stays done for
// at least MIN_DONE_HOURS after it was checked off. A bedtime chore done at
// 9 pm is back by 3 am; at most about 4 check-offs a day can be forced.

/**
 * How many days before its due date an open repeating chore is on the wall
 * screen's Kids → Chores (and, from that day, comes back once checked off):
 * weekly the whole week (6 days ahead: due Friday shows from Saturday),
 * every-two-weeks the whole two weeks (13), monthly the last week (7, so a
 * monthly job doesn't sit in a kid's column all month). Daily, custom and
 * one-offs aren't here: daily ones are always today's, and a one-off with a
 * deadline shows until it's done (lib/kioskChores.ts).
 */
export const CHORE_SHOW_AHEAD_DAYS: Readonly<Record<string, number>> = Object.freeze({ weekly: 6, biweekly: 13, monthly: 7 });

function showAheadDays(frequency: string): number | null {
  return Object.hasOwn(CHORE_SHOW_AHEAD_DAYS, frequency) ? CHORE_SHOW_AHEAD_DAYS[frequency] : null;
}

/** Least time a checked-off chore stays done, whatever zone is asked for. */
export const MIN_DONE_HOURS: Record<string, number> = { daily: 6, weekly: 6 * 24, biweekly: 13 * 24, monthly: 27 * 24 };
const MIN_DONE_HOURS_OTHER = 6;

/**
 * A real zone name ("America/Chicago", or an alias such as "Asia/Kolkata"
 * that this Node's list leaves out), else "UTC". Names only: letters, "_"
 * and "/", so offsets ("+13:59") and "Etc/GMT-14" count as UTC.
 */
export function namedTimeZoneOrUtc(timeZone: string): string {
  if (!/^[A-Za-z_]+(\/[A-Za-z_]+)*$/.test(timeZone)) return "UTC";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone }).format();
    return timeZone;
  } catch {
    return "UTC";
  }
}

/** The local day ("YYYY-MM-DD") a chore checked off on `doneDay` is due again, or null for a one-off. */
export function choreDueAgainOn(frequency: string, doneDay: string): string | null {
  switch (frequency) {
    case "once": return null;
    case "weekly": return addMaintenanceDays(doneDay, 7);
    case "biweekly": return addMaintenanceDays(doneDay, 14);
    case "monthly": return sameDayNextMonth(doneDay);
    // "daily", "custom" and anything unknown: tomorrow.
    default: return addMaintenanceDays(doneDay, 1);
  }
}

/**
 * The next due date of a weekly, biweekly or monthly chore on its own
 * schedule: `dueDate` moved on by whole periods until it's after `doneDay`.
 * Done early (Monday, due Friday) or on the day, that's next Friday; done
 * days late, the first Friday after. Monthly keeps the day of the month
 * (the 31st is the 30th in April and the 31st again in May).
 */
export function nextScheduledDue(frequency: string, dueDate: string, doneDay: string): string {
  if (frequency === "monthly") {
    for (let months = 1; ; months++) {
      const next = addMonthsKeepingDay(dueDate, months);
      if (next > doneDay || months > 1200) return next;
    }
  }
  const period = frequency === "biweekly" ? 14 : 7;
  const behind = Math.max(0, daysBetween(dueDate, doneDay));
  return addMaintenanceDays(dueDate, (Math.floor(behind / period) + 1) * period);
}

/**
 * For a dated weekly, biweekly or monthly chore checked off on `doneDay`: the
 * occurrence it comes back as, and the local day it comes back (that one's
 * show-ahead window, and never before the day after it was done). Null for
 * any other chore, which follows `choreDueAgainOn`.
 */
export function choreReopensOn(
  chore: { frequency: string; dueDate?: string | null },
  doneDay: string,
): { dueOn: string; opensOn: string } | null {
  const ahead = showAheadDays(chore.frequency);
  if (ahead === null || !chore.dueDate) return null;
  const dueOn = nextScheduledDue(chore.frequency, chore.dueDate, doneDay);
  const windowOpens = addMaintenanceDays(dueOn, -ahead);
  const dayAfter = addMaintenanceDays(doneDay, 1);
  return { dueOn, opensOn: windowOpens > dayAfter ? windowOpens : dayAfter };
}

/** Whether a chore completed at `completedAt` should be open again at `now`, in `timeZone`. */
export function choreDueAgain(
  chore: { frequency: string; completedAt: Date | null; dueDate?: string | null },
  timeZone: string,
  now: Date = new Date(),
): boolean {
  if (!chore.completedAt) return false;
  const zone = namedTimeZoneOrUtc(timeZone);
  const doneDay = dateInMaintenanceTimeZone(zone, chore.completedAt);
  const scheduled = choreReopensOn(chore, doneDay);
  // A dated weekly/biweekly/monthly chore comes back on its own schedule
  // (above); the 6-hour floor still stops a zone trick reopening it at once.
  const minHours = scheduled ? MIN_DONE_HOURS_OTHER
    : Object.hasOwn(MIN_DONE_HOURS, chore.frequency) ? MIN_DONE_HOURS[chore.frequency] : MIN_DONE_HOURS_OTHER;
  if (now.getTime() - chore.completedAt.getTime() < minHours * 3_600_000) return false;
  const opensOn = scheduled ? scheduled.opensOn : choreDueAgainOn(chore.frequency, doneDay);
  return opensOn !== null && dateInMaintenanceTimeZone(zone, now) >= opensOn;
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

function addMonthsKeepingDay(day: string, months: number): string {
  const [year, month, date] = day.split("-").map(Number);
  const index = year * 12 + (month - 1) + months;
  const nextYear = Math.floor(index / 12);
  const nextMonth = (index % 12) + 1;
  const lastDay = new Date(Date.UTC(nextYear, nextMonth, 0)).getUTCDate();
  return `${nextYear}-${String(nextMonth).padStart(2, "0")}-${String(Math.min(date, lastDay)).padStart(2, "0")}`;
}

function sameDayNextMonth(day: string): string {
  const [year, month, date] = day.split("-").map(Number);
  const nextYear = month === 12 ? year + 1 : year;
  const nextMonth = month === 12 ? 1 : month + 1;
  const lastDay = new Date(Date.UTC(nextYear, nextMonth, 0)).getUTCDate();
  return `${nextYear}-${String(nextMonth).padStart(2, "0")}-${String(Math.min(date, lastDay)).padStart(2, "0")}`;
}

/**
 * The checked-off chores to bring back now. Only "approved" ones: paid work
 * still waiting for a parent ("pending") is never reopened by a list request.
 */
export function choresToReopen<T extends { status: string; frequency: string; completedAt: Date | null; dueDate?: string | null }>(
  chores: T[],
  timeZone: string,
  now: Date = new Date(),
): T[] {
  return chores.filter(chore => chore.status === "approved" && choreDueAgain(chore, timeZone, now));
}

/**
 * The due date a repeating chore gets when it comes back. A dated weekly,
 * biweekly or monthly one: its next occurrence on its own schedule
 * (`nextScheduledDue`). Daily and custom: the day it's due again
 * (`choreDueAgainOn`, in the caller's zone), or the date it already had if a
 * parent set that later. No date stays no date.
 *
 * Before 2026-12-17 a reopened chore kept its first due date, so a daily chore
 * made on the 1st and done every day read "Overdue" on every row from the 2nd
 * on (owner: "overdue takes up too much space").
 */
export function reopenedDueDate(
  chore: { frequency: string; completedAt: Date | null; dueDate: string | null },
  timeZone: string,
): string | null {
  if (!chore.dueDate || !chore.completedAt) return chore.dueDate;
  const zone = namedTimeZoneOrUtc(timeZone);
  const doneDay = dateInMaintenanceTimeZone(zone, chore.completedAt);
  // Weekly, biweekly and monthly keep their own weekday / day of the month.
  const scheduled = choreReopensOn(chore, doneDay);
  if (scheduled) return scheduled.dueOn;
  const dueOn = choreDueAgainOn(chore.frequency, doneDay);
  return dueOn && dueOn > chore.dueDate ? dueOn : chore.dueDate;
}

/**
 * A missed weekly, biweekly or monthly chore (owner, 2026-12-17: "overdue
 * chores should fall off after being overdue for a day"): open, never checked
 * off, and due before yesterday. It moves on to its next occurrence on its
 * own schedule (missed last Friday → this Friday), so it shows again in that
 * week's window. Only the due date changes: no completion, no stars. Null
 * when it isn't one: daily and custom chores are always today's job, and a
 * one-off keeps its deadline (the wall screen just stops showing it,
 * lib/kioskChores.ts; the app still lists it as overdue).
 */
export function missedChoreNextDue(
  chore: { frequency: string; dueDate: string | null; completedAt: Date | null; status: string; startDate?: string | null; upForGrabs?: boolean },
  today: string,
): string | null {
  if (chore.completedAt || chore.status !== "open" || chore.upForGrabs || !chore.dueDate) return null;
  if (showAheadDays(chore.frequency) === null) return null;
  if (chore.startDate && chore.startDate > today) return null;
  const yesterday = addMaintenanceDays(today, -1);
  if (chore.dueDate >= yesterday) return null;
  return nextScheduledDue(chore.frequency, chore.dueDate, yesterday);
}

/**
 * Whether an open chore is overdue on `today`: due before today and not done.
 * A daily chore never is: its job is always today's (missing yesterday's
 * doesn't make two), so it shows as an ordinary row, not a red one. One-offs,
 * weekly, biweekly and monthly chores past their date are.
 */
export function choreIsOverdue(
  chore: { frequency: string; dueDate: string | null; completedAt?: Date | null; startDate?: string | null },
  today: string,
): boolean {
  if (chore.completedAt || !chore.dueDate || chore.dueDate >= today) return false;
  if (chore.startDate && chore.startDate > today) return false;
  return chore.frequency !== "daily";
}
