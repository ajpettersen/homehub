import type { CalendarEvent } from "./week";

// The app's month view (Calendar → Month): Monday-based weeks covering a
// month, and which events touch each day, by the same span rules as the
// week view (week.ts: all-day ends exclusive, local days). Self-contained, so
// test/calendar-month.test.mjs can load it in plain Node.

function localDay(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function addDays(dateOnly: string, days: number): string {
  const date = new Date(`${dateOnly}T12:00:00`);
  date.setDate(date.getDate() + days);
  return localDay(date);
}

function mondayOf(dateOnly: string): string {
  const dow = new Date(`${dateOnly}T12:00:00`).getDay();
  return addDays(dateOnly, -((dow + 6) % 7));
}

/** First and last local day an event touches, as week.ts's eventSpan. */
function eventSpan(event: CalendarEvent): { first: string; last: string } {
  if (event.allDay) {
    const last = event.end && event.end > event.start ? addDays(event.end, -1) : event.start;
    return { first: event.start, last };
  }
  const first = localDay(new Date(event.start));
  if (!event.end) return { first, last: first };
  const last = localDay(new Date(new Date(event.end).getTime() - 1));
  return { first, last: last < first ? first : last };
}

/** "2026-12" for the month a date falls in, and moving months. */
export function monthOf(dateOnly: string): string {
  return dateOnly.slice(0, 7);
}

export function addMonths(month: string, count: number): string {
  const [year, mon] = month.split("-").map(Number);
  const index = year * 12 + (mon - 1) + count;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

export function monthLabel(month: string): string {
  return new Date(`${month}-01T12:00:00`).toLocaleDateString(undefined, { month: "long", year: "numeric" });
}

/** The weeks (Monday first) that show a month: 4 to 6 rows of 7 days. */
export function monthWeeks(month: string): string[][] {
  const first = `${month}-01`;
  const next = `${addMonths(month, 1)}-01`;
  const weeks: string[][] = [];
  for (let monday = mondayOf(first); monday < next; monday = addDays(monday, 7)) {
    weeks.push(Array.from({ length: 7 }, (_, index) => addDays(monday, index)));
  }
  return weeks;
}

/** Each day's events, all-day ones first, then by start time. */
export function eventsByDay(events: CalendarEvent[], days: string[]): Map<string, CalendarEvent[]> {
  const byDay = new Map(days.map(day => [day, [] as CalendarEvent[]]));
  if (days.length === 0) return byDay;
  const first = days[0];
  const last = days[days.length - 1];
  for (const event of events) {
    const span = eventSpan(event);
    if (span.last < first || span.first > last) continue;
    for (let day = span.first < first ? first : span.first; day <= span.last && day <= last; day = addDays(day, 1)) {
      byDay.get(day)?.push(event);
    }
  }
  for (const list of byDay.values()) {
    list.sort((a, b) => (a.allDay === b.allDay ? a.start.localeCompare(b.start) : a.allDay ? -1 : 1));
  }
  return byDay;
}
