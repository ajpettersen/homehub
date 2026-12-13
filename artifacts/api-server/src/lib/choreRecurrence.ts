import { addMaintenanceDays, dateInMaintenanceTimeZone } from "./maintenanceDates";

// When a checked-off repeating chore is due again, counted in the household's
// own calendar days (never hours, never the server's UTC day):
//   daily (and custom): the next local day, from midnight.
//   weekly: 7 local days after the day it was done (the same weekday next week).
//   biweekly: 14 local days after.
//   monthly: the same day of the next month, or that month's last day when it
//     is shorter (done Jan 31 → due again Feb 28/29).
// A one-off never comes back.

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
  const dueOn = choreDueAgainOn(chore.frequency, dateInMaintenanceTimeZone(timeZone, chore.completedAt));
  return dueOn !== null && dateInMaintenanceTimeZone(timeZone, now) >= dueOn;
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
