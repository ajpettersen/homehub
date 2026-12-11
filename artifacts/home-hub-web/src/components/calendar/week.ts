import { getLocalDateOnly } from "@/lib/dateOnly";
import type { KioskEvent } from "@/components/kiosk/KioskCalendar";

// Week layout for the app's Calendar page, the same rules as the wall screen's
// Calendar tab (components/kiosk/KioskCalendar.tsx): Monday-based weeks in the
// browser's local time, all-day and day-long events as bars, all-day ends
// exclusive. Kept separate so the wall screen's file stays its own agent's.

export type CalendarEvent = KioskEvent;

const HOUR = 60 * 60_000;

export function addDays(dateOnly: string, days: number): string {
  const date = new Date(`${dateOnly}T12:00:00`);
  date.setDate(date.getDate() + days);
  return getLocalDateOnly(date);
}

export function mondayOf(dateOnly: string): string {
  const dow = new Date(`${dateOnly}T12:00:00`).getDay();
  return addDays(dateOnly, -((dow + 6) % 7));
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

export function layoutWeek(events: CalendarEvent[], monday: string): Week {
  const days = Array.from({ length: 7 }, (_, index) => addDays(monday, index));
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
