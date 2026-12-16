// The words in the app's event details sheet (components/calendar/EventDetails.tsx):
// when it is and which calendars it came from. Only what /api/app/calendar
// already sends; the calendar's own description and location never reach the
// browser (CLAUDE.md: getWallScreenCalendar returns a whitelist).

export interface DetailsEventLike {
  start: string;
  end: string | null;
  allDay: boolean;
  calendar: string;
  calendars?: string[];
  travelMinutes?: number | null;
}

function localDay(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function dayWords(dateOnly: string): string {
  return new Date(`${dateOnly}T12:00:00`).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
}

function clock(date: Date): string {
  return date.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}

function previousDay(dateOnly: string): string {
  const date = new Date(`${dateOnly}T12:00:00`);
  date.setDate(date.getDate() - 1);
  return localDay(date);
}

/**
 * "Fri, Dec 18 · All day", "Fri, Dec 18 – Sun, Dec 20" (all-day ends are
 * exclusive), "Fri, Dec 18 · 7:30 AM – 8:30 AM", or across days
 * "Fri, Dec 18, 6:00 PM – Sat, Dec 19, 10:00 AM".
 */
export function eventWhen(event: DetailsEventLike): string {
  if (event.allDay) {
    const last = event.end && event.end > event.start ? previousDay(event.end) : event.start;
    return last === event.start ? `${dayWords(event.start)} · All day` : `${dayWords(event.start)} – ${dayWords(last)}`;
  }
  const start = new Date(event.start);
  const startDay = localDay(start);
  if (!event.end) return `${dayWords(startDay)} · ${clock(start)}`;
  const end = new Date(event.end);
  const endDay = localDay(end);
  return endDay === startDay
    ? `${dayWords(startDay)} · ${clock(start)} – ${clock(end)}`
    : `${dayWords(startDay)}, ${clock(start)} – ${dayWords(endDay)}, ${clock(end)}`;
}

/** Every calendar the event was on, the first one first, each once. */
export function eventCalendars(event: DetailsEventLike): string[] {
  const all = event.calendars && event.calendars.length > 0 ? event.calendars : [event.calendar];
  return [...new Set([event.calendar, ...all].filter(Boolean))];
}

/** "Leave by 3:40 PM" when a parent set a travel time for the series. */
export function leaveBy(event: DetailsEventLike): string | null {
  if (event.allDay || !event.travelMinutes || event.travelMinutes <= 0) return null;
  return `Leave by ${clock(new Date(new Date(event.start).getTime() - event.travelMinutes * 60_000))}`;
}
