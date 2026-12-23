import type { KioskEvent } from "@/components/kiosk/KioskCalendar";

// Week layout for the app's Calendar page and Home, the same rules as the wall
// screen's Calendar tab (components/kiosk/KioskCalendar.tsx): seven days in the
// browser's local time, all-day and day-long events as bars, all-day ends
// exclusive. Home lays out the Monday-based week; the Calendar page's week
// view starts at today, so days already over fall off (`rollingWeekStart`).
// Kept separate so the wall screen's file stays its own agent's, and
// self-contained so test/calendar-week.test.mjs can load it in plain Node.

/**
 * An event as /api/app/calendar sends it: the wall screen's fields, plus, for
 * a household admin, opaque keys to save who it's for with (one per calendar
 * it came from) and whether a parent's choice is in force.
 */
export type CalendarEvent = KioskEvent & { whoKeys?: string[]; peopleChosen?: boolean };

const HOUR = 60 * 60_000;

/** The local calendar day, never UTC (same as lib/dateOnly's getLocalDateOnly). */
function getLocalDateOnly(date: Date): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

export function addDays(dateOnly: string, days: number): string {
  const date = new Date(`${dateOnly}T12:00:00`);
  date.setDate(date.getDate() + days);
  return getLocalDateOnly(date);
}

export function mondayOf(dateOnly: string): string {
  const dow = new Date(`${dateOnly}T12:00:00`).getDay();
  return addDays(dateOnly, -((dow + 6) % 7));
}

/**
 * How many 7-day pages the Calendar page's week view has: today's and the one
 * after. The server reads calendars 14 days ahead of now (lib/kioskFeeds.ts),
 * so the last page (today + 7 to today + 13) is always inside what it returns.
 */
export const ROLLING_WEEKS = 2;

/** First day of the Calendar page's week view: today, then 7 days on per page. Days already over never show. */
export function rollingWeekStart(today: string, page: number): string {
  return addDays(today, Math.min(Math.max(page, 0), ROLLING_WEEKS - 1) * 7);
}

/** First and last local day an event touches (all-day ends are exclusive). */
function eventSpan(event: CalendarEvent): { first: string; last: string } {
  if (event.allDay) {
    const last = event.end && event.end > event.start ? addDays(event.end, -1) : event.start;
    return { first: event.start, last };
  }
  const first = getLocalDateOnly(new Date(event.start));
  if (!event.end) return { first, last: first };
  const last = getLocalDateOnly(new Date(new Date(event.end).getTime() - 1));
  return { first, last: last < first ? first : last };
}

/** All-day events, and timed ones a day or longer (a trip), are drawn as bars. */
function isBar(event: CalendarEvent): boolean {
  if (event.allDay) return true;
  return !!event.end && new Date(event.end).getTime() - new Date(event.start).getTime() >= 24 * HOUR;
}

export function timeLabel(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

export function weekdayShort(dateOnly: string): string {
  return new Date(`${dateOnly}T12:00:00`).toLocaleDateString(undefined, { weekday: "short" });
}

export function weekdayLong(dateOnly: string): string {
  return new Date(`${dateOnly}T12:00:00`).toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" });
}

export function dayNumber(dateOnly: string): string {
  return String(Number(dateOnly.slice(8, 10)));
}

export function rangeLabel(days: string[]): string {
  const first = new Date(`${days[0]}T12:00:00`);
  const last = new Date(`${days[6]}T12:00:00`);
  const sameMonth = first.getMonth() === last.getMonth();
  const from = first.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const to = sameMonth ? String(last.getDate()) : last.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  return `${from} – ${to}`;
}

export type Status = "past" | "now" | "soon" | "later";
export function statusOf(event: CalendarEvent, now: Date): Status {
  const start = new Date(event.start).getTime();
  const end = event.end ? new Date(event.end).getTime() : start;
  const at = now.getTime();
  if (Math.max(start, end) <= at) return "past";
  if (start <= at) return "now";
  if (start - at <= HOUR) return "soon";
  return "later";
}

export interface Bar { event: CalendarEvent; from: number; to: number; lane: number; openStart: boolean; openEnd: boolean }
export interface Week { days: string[]; bars: Bar[]; timed: CalendarEvent[][]; lanes: number }

/** Seven days from `firstDay` (a Monday on Home, today on the Calendar page). */
export function layoutWeek(events: CalendarEvent[], firstDay: string): Week {
  const days = Array.from({ length: 7 }, (_, index) => addDays(firstDay, index));
  const timed: CalendarEvent[][] = days.map(() => []);
  const bars: Bar[] = [];
  for (const event of events) {
    const { first, last } = eventSpan(event);
    if (last < days[0] || first > days[6]) continue;
    if (isBar(event)) {
      const from = first < days[0] ? 0 : days.indexOf(first);
      const to = last > days[6] ? 6 : days.indexOf(last);
      if (from < 0 || to < 0) continue;
      bars.push({ event, from, to, lane: 0, openStart: first < days[0], openEnd: last > days[6] });
    } else {
      const index = days.indexOf(first);
      if (index >= 0) timed[index].push(event);
    }
  }
  for (const list of timed) list.sort((a, b) => a.start.localeCompare(b.start));
  bars.sort((a, b) => a.from - b.from || (b.to - b.from) - (a.to - a.from) || a.event.title.localeCompare(b.event.title));
  const laneEnds: number[] = [];
  for (const bar of bars) {
    let lane = laneEnds.findIndex(end => end < bar.from);
    if (lane < 0) { lane = laneEnds.length; laneEnds.push(bar.to); } else laneEnds[lane] = bar.to;
    bar.lane = lane;
  }
  return { days, bars, timed, lanes: laneEnds.length };
}

export function barsOn(week: Week, index: number): Bar[] {
  return week.bars.filter(bar => bar.from <= index && index <= bar.to).sort((a, b) => a.lane - b.lane);
}
