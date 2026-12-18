// Home check reminders: when a home is next due for its photo check-up.
// Pure, so test/home-check-reminders.test.ts runs it without a database.
// A parent picks every 1, 3, 6 or 12 months for a home (no pick = never);
// the count starts at the home's last finished check, else the day the
// reminder was set.

export const REMIND_EVERY = [1, 3, 6, 12] as const;
export type RemindEvery = (typeof REMIND_EVERY)[number];
export const isRemindEvery = (value: unknown): value is RemindEvery => (REMIND_EVERY as readonly unknown[]).includes(value);

/** A check that came due stays on Home, and may still be pushed, for this many days. Then it waits for the next time round. */
export const REMIND_SHOW_DAYS = 14;
/** The phone alert only goes out between these times on the parent's clock. */
export const REMIND_PUSH_FROM = "09:00";
export const REMIND_PUSH_UNTIL = "20:00";

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const pad = (value: number) => String(value).padStart(2, "0");

/** "2026-01-31" + 1 month = "2026-02-28": the same day of the month, or the month's last. Null for a day that isn't one. */
export function addMonths(day: string, months: number): string | null {
  const parts = DAY.exec(day);
  if (!parts || !Number.isInteger(months)) return null;
  const [year, month, date] = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
  if (month < 1 || month > 12 || date < 1 || date > 31) return null;
  const index = year * 12 + (month - 1) + months;
  const toYear = Math.floor(index / 12);
  const toMonth = index % 12;
  const last = new Date(Date.UTC(toYear, toMonth + 1, 0)).getUTCDate();
  return `${toYear}-${pad(toMonth + 1)}-${pad(Math.min(date, last))}`;
}

/** Whole days from one "YYYY-MM-DD" to another (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}

export interface ReminderState {
  /** The latest day it came due, today or earlier; null when it hasn't yet. */
  dueDay: string | null;
  /** The next day it comes due, after today. */
  nextDay: string | null;
  /** Due within the last REMIND_SHOW_DAYS: Home shows it and the phone may be told. */
  showing: boolean;
}

/**
 * Where a home's reminder stands today. Due days are the start day plus the
 * time frame, twice it, and so on, each counted from the start day (so the
 * 31st doesn't drift to the 28th for good after February).
 */
export function reminderState(startDay: string, every: RemindEvery, today: string): ReminderState {
  const none: ReminderState = { dueDay: null, nextDay: null, showing: false };
  if (!DAY.test(today) || !isRemindEvery(every)) return none;
  let dueDay: string | null = null;
  // 50 years of monthly reminders at most; a start day in the future just waits.
  for (let times = 1; times <= 600; times += 1) {
    const day = addMonths(startDay, every * times);
    if (!day) return none;
    if (day > today) return { dueDay, nextDay: day, showing: dueDay !== null && daysBetween(dueDay, today) < REMIND_SHOW_DAYS };
    dueDay = day;
  }
  return none;
}

/** A home's name as a phone alert may say it: one plain line, capped. */
export function homeNameForAlert(name: unknown): string {
  if (typeof name !== "string") return "";
  // eslint-disable-next-line no-control-regex
  return name.replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, 40);
}
