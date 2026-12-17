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
// The zone comes from the caller (the wall screen's or the app's clock), and
// nothing stores the household's own yet. So that a caller can't pick a zone
// whose midnight has just passed and reopen a chore over and over (each new
// check-off earns its points again), two limits apply: only named IANA zones
// count (offsets like "+13:59" are read as UTC), and a chore stays done for
// at least MIN_DONE_HOURS after it was checked off. A bedtime chore done at
// 9 pm is back by 3 am; at most about 4 check-offs a day can be forced.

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

/** Whether a chore completed at `completedAt` should be open again at `now`, in `timeZone`. */
export function choreDueAgain(
  chore: { frequency: string; completedAt: Date | null },
  timeZone: string,
  now: Date = new Date(),
): boolean {
  if (!chore.completedAt) return false;
  const minHours = Object.hasOwn(MIN_DONE_HOURS, chore.frequency) ? MIN_DONE_HOURS[chore.frequency] : MIN_DONE_HOURS_OTHER;
  if (now.getTime() - chore.completedAt.getTime() < minHours * 3_600_000) return false;
  const zone = namedTimeZoneOrUtc(timeZone);
  const dueOn = choreDueAgainOn(chore.frequency, dateInMaintenanceTimeZone(zone, chore.completedAt));
  return dueOn !== null && dateInMaintenanceTimeZone(zone, now) >= dueOn;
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
export function choresToReopen<T extends { status: string; frequency: string; completedAt: Date | null }>(
  chores: T[],
  timeZone: string,
  now: Date = new Date(),
): T[] {
  return chores.filter(chore => chore.status === "approved" && choreDueAgain(chore, timeZone, now));
}

/**
 * The due date a repeating chore gets when it comes back: the day it's due
 * again (`choreDueAgainOn`, in the caller's zone), or the date it already had
 * if a parent set that later. No date stays no date.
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
  const dueOn = choreDueAgainOn(chore.frequency, dateInMaintenanceTimeZone(zone, chore.completedAt));
  return dueOn && dueOn > chore.dueDate ? dueOn : chore.dueDate;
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
