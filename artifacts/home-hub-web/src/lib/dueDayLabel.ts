import { differenceInCalendarDays, parseISO } from "date-fns";

/** Whole calendar days from today to a YYYY-MM-DD date (negative = past). */
export function daysUntilDate(date: string, now: Date = new Date()): number {
  return differenceInCalendarDays(parseISO(date), now);
}

/** "Due today", "Due tomorrow", "Due in 3 days", "1 day overdue", "4 days overdue". */
export function dueDayLabel(days: number): string {
  if (days === 0) return "Due today";
  if (days === 1) return "Due tomorrow";
  if (days > 1) return `Due in ${days} days`;
  const late = -days;
  return `${late} day${late === 1 ? "" : "s"} overdue`;
}
