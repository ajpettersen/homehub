import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CalendarDays, ChevronLeft, ChevronRight, Loader2, X } from "lucide-react";
import { getLocalDateOnly } from "@/lib/dateOnly";

/**
 * The wall screen's Calendar tab: a Monday-based week of the household's
 * calendars, readable from across the room. All-day and multi-day things are
 * bars along the top, every calendar has its own colour, today is ringed,
 * what's over is dimmed, and what starts within the hour stands out. Nothing
 * scrolls: each day shows what fits plus "+N more", and tapping a day opens
 * all of it, a page at a time.
 */

export interface KioskEvent { id: string; title: string; start: string; end: string | null; allDay: boolean; calendar: string }
export interface KioskCalendar {
  configured: boolean;
  events: KioskEvent[];
  failedCalendars: string[];
  /** Calendars still downloading for the first time (right after a server restart). Missing from older servers. */
  pending?: string[];
}

interface PagedRow { key: string; height: number; node: React.ReactNode; heading?: boolean }
export interface CalendarKit {
  GLASS: string;
  PagedList: (props: { rows: PagedRow[]; resetKey?: string; pager?: "below" | "compact" | "side" }) => React.ReactNode;
}
interface Shape { short: boolean; wide: boolean; compact: boolean }

// ---------------------------------------------------------------------------
// Colours: one per calendar, calm enough for frosted glass, light and dark.
// ---------------------------------------------------------------------------

export interface CalendarColor {
  /** Small marks: dots and row bars. */
  dot: string;
  /** Times and labels in the calendar's colour. */
  text: string;
  /** A light wash behind a timed event. */
  soft: string;
  /** The left edge of a timed event. */
  edge: string;
  /** Solid bars (all-day and multi-day). */
  bar: string;
  /** "Starts soon" outline. */
  ring: string;
}

const PALETTE: CalendarColor[] = [
  { dot: "bg-teal-500", text: "text-teal-700 dark:text-teal-300", soft: "bg-teal-500/12 dark:bg-teal-400/15", edge: "border-teal-500", bar: "bg-teal-600 text-white dark:bg-teal-500/85", ring: "ring-teal-500" },
  { dot: "bg-violet-500", text: "text-violet-700 dark:text-violet-300", soft: "bg-violet-500/12 dark:bg-violet-400/15", edge: "border-violet-500", bar: "bg-violet-600 text-white dark:bg-violet-500/85", ring: "ring-violet-500" },
  { dot: "bg-amber-500", text: "text-amber-700 dark:text-amber-300", soft: "bg-amber-500/14 dark:bg-amber-400/15", edge: "border-amber-500", bar: "bg-amber-600 text-white dark:bg-amber-500/85", ring: "ring-amber-500" },
  { dot: "bg-rose-500", text: "text-rose-700 dark:text-rose-300", soft: "bg-rose-500/12 dark:bg-rose-400/15", edge: "border-rose-500", bar: "bg-rose-600 text-white dark:bg-rose-500/85", ring: "ring-rose-500" },
  { dot: "bg-sky-500", text: "text-sky-700 dark:text-sky-300", soft: "bg-sky-500/12 dark:bg-sky-400/15", edge: "border-sky-500", bar: "bg-sky-600 text-white dark:bg-sky-500/85", ring: "ring-sky-500" },
  { dot: "bg-fuchsia-500", text: "text-fuchsia-700 dark:text-fuchsia-300", soft: "bg-fuchsia-500/12 dark:bg-fuchsia-400/15", edge: "border-fuchsia-500", bar: "bg-fuchsia-600 text-white dark:bg-fuchsia-500/85", ring: "ring-fuchsia-500" },
];

/**
 * Each calendar's colour, by its name in alphabetical order. Calendars still
 * loading or failing count too, so colours don't shuffle once they arrive.
 */
export function calendarColors(calendar: KioskCalendar): Map<string, CalendarColor> {
  const names = [...new Set([
    ...calendar.events.map(event => event.calendar),
    ...calendar.failedCalendars,
    ...(calendar.pending ?? []),
  ])].sort((a, b) => a.localeCompare(b));
  return new Map(names.map((name, index) => [name, PALETTE[index % PALETTE.length]]));
}

export function colorOf(colors: Map<string, CalendarColor>, calendar: string): CalendarColor {
  return colors.get(calendar) ?? PALETTE[0];
}

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

const HOUR = 60 * 60_000;
const SOON_MS = HOUR;

function addDays(dateOnly: string, days: number): string {
  const date = new Date(`${dateOnly}T12:00:00`);
  date.setDate(date.getDate() + days);
  return getLocalDateOnly(date);
}

function mondayOf(dateOnly: string): string {
  const dow = new Date(`${dateOnly}T12:00:00`).getDay();
  return addDays(dateOnly, -((dow + 6) % 7));
}

/** First and last local day an event touches (all-day ends are exclusive). */
function eventSpan(event: KioskEvent): { first: string; last: string } {
  if (event.allDay) {
    const last = event.end && event.end > event.start ? addDays(event.end, -1) : event.start;
    return { first: event.start, last };
  }
  const start = new Date(event.start);
  const first = getLocalDateOnly(start);
  if (!event.end) return { first, last: first };
  const last = getLocalDateOnly(new Date(new Date(event.end).getTime() - 1));
  return { first, last: last < first ? first : last };
}

/** All-day events, and timed ones a day or longer (a trip), are drawn as bars. */
function isBar(event: KioskEvent): boolean {
  if (event.allDay) return true;
  return !!event.end && new Date(event.end).getTime() - new Date(event.start).getTime() >= 24 * HOUR;
}

function timeLabel(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

function weekdayShort(dateOnly: string): string {
  return new Date(`${dateOnly}T12:00:00`).toLocaleDateString(undefined, { weekday: "short" });
}

function dayNumber(dateOnly: string): string {
  return String(Number(dateOnly.slice(8, 10)));
}

function rangeLabel(days: string[]): string {
  const first = new Date(`${days[0]}T12:00:00`);
  const last = new Date(`${days[6]}T12:00:00`);
  const sameMonth = first.getMonth() === last.getMonth();
  const from = first.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  const to = sameMonth ? String(last.getDate()) : last.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  return `${from} – ${to}`;
}

type Status = "past" | "now" | "soon" | "later";
function statusOf(event: KioskEvent, now: Date): Status {
  const start = new Date(event.start).getTime();
  const end = event.end ? new Date(event.end).getTime() : start;
  const at = now.getTime();
  if (Math.max(start, end) <= at) return "past";
  if (start <= at) return "now";
  if (start - at <= SOON_MS) return "soon";
  return "later";
}

// ---------------------------------------------------------------------------
// The week, laid out
// ---------------------------------------------------------------------------

interface Bar { event: KioskEvent; from: number; to: number; lane: number; openStart: boolean; openEnd: boolean }
interface Week { days: string[]; bars: Bar[]; timed: KioskEvent[][]; lanes: number }

function layoutWeek(events: KioskEvent[], monday: string): Week {
  const days = Array.from({ length: 7 }, (_, index) => addDays(monday, index));
  const timed: KioskEvent[][] = days.map(() => []);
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
  // Earliest first, longer first, each in the first lane it fits.
  bars.sort((a, b) => a.from - b.from || (b.to - b.from) - (a.to - a.from) || a.event.title.localeCompare(b.event.title));
  const laneEnds: number[] = [];
  for (const bar of bars) {
    let lane = laneEnds.findIndex(end => end < bar.from);
    if (lane < 0) { lane = laneEnds.length; laneEnds.push(bar.to); } else laneEnds[lane] = bar.to;
    bar.lane = lane;
  }
  return { days, bars, timed, lanes: laneEnds.length };
}

function barsOn(week: Week, index: number): Bar[] {
  return week.bars.filter(bar => bar.from <= index && index <= bar.to).sort((a, b) => a.lane - b.lane);
}

/**
 * The `count` events to show from a day's list. Today keeps what's still to
 * come over what's already over, so the screen never hides the next thing.
 */
function pick(events: KioskEvent[], count: number, now: Date, isToday: boolean): KioskEvent[] {
  if (events.length <= count) return events;
  if (count <= 0) return [];
  if (!isToday) return events.slice(0, count);
  const firstUpcoming = events.findIndex(event => statusOf(event, now) !== "past");
  const from = firstUpcoming < 0 ? events.length - count : Math.min(firstUpcoming, events.length - count);
  return events.slice(from, from + count);
}

function useHeight<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T | null>(null);
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const update = () => setHeight(element.clientHeight);
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, height];
}

// ---------------------------------------------------------------------------
// Pieces
// ---------------------------------------------------------------------------

const MORE_HEIGHT = 34;

function MoreLine({ hidden }: { hidden: number }) {
  return (
    <span style={{ height: MORE_HEIGHT }} className="flex shrink-0 items-center gap-1 px-1 text-lg font-bold text-primary">
      +{hidden} more <ChevronRight className="h-5 w-5" />
    </span>
  );
}

function BarPill({ bar, colors, className = "" }: { bar: Pick<Bar, "event" | "openStart" | "openEnd">; colors: Map<string, CalendarColor>; className?: string }) {
  const color = colorOf(colors, bar.event.calendar);
  const rounding = `${bar.openStart ? "rounded-l-sm" : "rounded-l-xl"} ${bar.openEnd ? "rounded-r-sm" : "rounded-r-xl"}`;
  return (
    <span className={`flex min-w-0 items-center gap-1.5 px-3 font-semibold shadow-sm ${color.bar} ${rounding} ${className}`}>
      {bar.openStart && <ChevronLeft className="-ml-1.5 h-4 w-4 shrink-0 opacity-80" />}
      <span className="min-w-0 flex-1 truncate">{bar.event.title}</span>
      {bar.openEnd && <ChevronRight className="-mr-1.5 h-4 w-4 shrink-0 opacity-80" />}
    </span>
  );
}

/** One timed event as a two-line block (the 7-column week). */
function EventBlock({ event, colors, now, height }: { event: KioskEvent; colors: Map<string, CalendarColor>; now: Date; height: number }) {
  const color = colorOf(colors, event.calendar);
  const status = statusOf(event, now);
  const highlight = status === "now" || status === "soon";
  return (
    <div
      style={{ height: height - 6 }}
      className={`flex min-w-0 flex-col justify-center rounded-xl border-l-4 pl-2.5 pr-2 ${color.edge} ${color.soft} ${status === "past" ? "opacity-45" : ""} ${highlight ? `ring-2 ${color.ring}` : ""}`}
    >
      <span className={`truncate text-base font-bold leading-tight tabular-nums ${color.text}`}>
        {status === "now" ? "Now" : status === "soon" ? `Soon · ${timeLabel(event.start)}` : timeLabel(event.start)}
      </span>
      <span className="truncate text-lg font-semibold leading-snug">{event.title}</span>
    </div>
  );
}

/** One timed event on a single line (the portrait day cards). */
function EventLine({ event, colors, now }: { event: KioskEvent; colors: Map<string, CalendarColor>; now: Date }) {
  const color = colorOf(colors, event.calendar);
  const status = statusOf(event, now);
  const highlight = status === "now" || status === "soon";
  return (
    <div className={`flex h-full w-full min-w-0 items-center gap-2.5 rounded-xl px-1.5 ${status === "past" ? "opacity-45" : ""} ${highlight ? `${color.soft} ring-2 ${color.ring}` : ""}`}>
      <span className={`h-7 w-1.5 shrink-0 rounded-full ${color.dot}`} />
      <span className={`w-[5.75rem] shrink-0 text-lg font-bold tabular-nums ${color.text}`}>{status === "now" ? "Now" : timeLabel(event.start)}</span>
      <span className="min-w-0 flex-1 truncate text-xl font-semibold">{event.title}</span>
    </div>
  );
}

function Legend({ colors }: { colors: Map<string, CalendarColor> }) {
  if (colors.size < 2) return null;
  return (
    <ul className="flex min-w-0 flex-1 items-center justify-center gap-4 overflow-hidden" aria-label="Calendars">
      {[...colors].map(([name, color]) => (
        <li key={name} className="flex min-w-0 items-center gap-2 text-lg font-semibold">
          <span className={`h-3.5 w-3.5 shrink-0 rounded-full ${color.dot}`} />
          <span className="max-w-[9rem] truncate">{name}</span>
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------------------
// Wide: seven columns
// ---------------------------------------------------------------------------

function WideWeek({ week, colors, now, today, shape, loading, onOpen }: {
  week: Week; colors: Map<string, CalendarColor>; now: Date; today: string; shape: Shape; loading: boolean; onOpen: (day: string) => void;
}) {
  const maxLanes = shape.compact ? 1 : shape.short ? 2 : 3;
  const lanes = Math.min(maxLanes, week.lanes);
  const laneHeight = shape.compact ? 30 : 36;
  const rowHeight = shape.compact ? 52 : 64;
  const todayIndex = week.days.indexOf(today);
  return (
    <div
      className="grid min-h-0 flex-1 gap-x-1.5"
      style={{
        gridTemplateColumns: "repeat(7, minmax(0, 1fr))",
        gridTemplateRows: `auto ${lanes > 0 ? `repeat(${lanes}, ${laneHeight}px) ` : ""}minmax(0, 1fr)`,
      }}
    >
      {week.days.map((day, index) => {
        const isToday = day === today;
        const weekend = index >= 5;
        return (
          <div
            key={`bg-${day}`}
            style={{ gridColumn: index + 1, gridRow: "1 / -1" }}
            className={`rounded-2xl ${isToday ? "bg-primary/10 ring-2 ring-primary/60" : weekend ? "bg-foreground/[0.04] dark:bg-white/[0.04]" : ""}`}
            aria-hidden="true"
          />
        );
      })}
      {week.days.map((day, index) => {
        const isToday = day === today;
        return (
          <button
            key={`head-${day}`}
            type="button"
            onClick={() => onOpen(day)}
            style={{ gridColumn: index + 1, gridRow: 1 }}
            className={`flex min-h-12 min-w-0 items-baseline justify-center gap-2 px-1 ${shape.compact ? "pt-1" : "pt-2 pb-1"} ${day < today ? "opacity-55" : ""}`}
          >
            <span className={`truncate text-lg font-bold uppercase tracking-wide ${isToday ? "text-primary" : "text-muted-foreground"}`}>{weekdayShort(day)}</span>
            <span className={`font-serif font-semibold tabular-nums ${shape.compact ? "text-2xl" : "text-3xl"} ${isToday ? "text-primary" : ""}`}>{dayNumber(day)}</span>
          </button>
        );
      })}
      {week.bars.filter(bar => bar.lane < lanes).map(bar => (
        <button
          key={`bar-${bar.event.id}`}
          type="button"
          // Opens today if the bar covers it, otherwise its first day.
          onClick={() => onOpen(todayIndex >= bar.from && todayIndex <= bar.to ? today : week.days[bar.from])}
          style={{ gridColumn: `${bar.from + 1} / ${bar.to + 2}`, gridRow: bar.lane + 2 }}
          className="flex min-w-0 items-center px-0.5 py-[3px]"
        >
          <BarPill bar={bar} colors={colors} className={`h-full w-full ${shape.compact ? "text-base" : "text-lg"}`} />
        </button>
      ))}
      {week.days.map((day, index) => (
        <DayColumn
          key={`body-${day}`}
          day={day}
          index={index}
          week={week}
          lanes={lanes}
          colors={colors}
          now={now}
          today={today}
          rowHeight={rowHeight}
          loading={loading}
          onOpen={onOpen}
        />
      ))}
    </div>
  );
}

function DayColumn({ day, index, week, lanes, colors, now, today, rowHeight, loading, onOpen }: {
  day: string; index: number; week: Week; lanes: number; colors: Map<string, CalendarColor>; now: Date; today: string;
  rowHeight: number; loading: boolean; onOpen: (day: string) => void;
}) {
  const [ref, height] = useHeight<HTMLDivElement>();
  const events = week.timed[index];
  const hiddenBars = barsOn(week, index).filter(bar => bar.lane >= lanes).length;
  const isToday = day === today;
  const fitsAll = height === 0 || (events.length * rowHeight <= height && hiddenBars === 0);
  const count = fitsAll ? events.length : Math.max(0, Math.floor((height - MORE_HEIGHT) / rowHeight));
  const shown = pick(events, count, now, isToday);
  const hidden = events.length - shown.length + hiddenBars;
  return (
    <button
      type="button"
      onClick={() => onOpen(day)}
      style={{ gridColumn: index + 1, gridRow: -2 }}
      className={`flex min-h-0 min-w-0 flex-col px-1.5 pb-1.5 pt-1 text-left ${day < today ? "opacity-60" : ""}`}
    >
      <div ref={ref} className="flex min-h-0 w-full flex-1 flex-col overflow-hidden">
        {shown.map(event => (
          <div key={event.id} style={{ height: rowHeight }} className="flex shrink-0 flex-col justify-start">
            <EventBlock event={event} colors={colors} now={now} height={rowHeight} />
          </div>
        ))}
        {hidden > 0 && <MoreLine hidden={hidden} />}
        {events.length === 0 && hiddenBars === 0 && !loading && week.bars.every(bar => bar.from > index || bar.to < index) && (
          <span className="px-1 pt-1 text-lg font-medium text-muted-foreground">Free</span>
        )}
      </div>
    </button>
  );
}

// ---------------------------------------------------------------------------
// Tall: day cards, two across
// ---------------------------------------------------------------------------

function DayCard({ day, index, week, colors, now, today, shape, loading, onOpen }: {
  day: string; index: number; week: Week; colors: Map<string, CalendarColor>; now: Date; today: string; shape: Shape; loading: boolean; onOpen: (day: string) => void;
}) {
  const [ref, height] = useHeight<HTMLDivElement>();
  const rowHeight = shape.compact ? 40 : 46;
  const bars = barsOn(week, index);
  const events = week.timed[index];
  const isToday = day === today;
  const total = bars.length + events.length;
  const fitsAll = height === 0 || total * rowHeight <= height;
  const room = fitsAll ? total : Math.max(0, Math.floor((height - MORE_HEIGHT) / rowHeight));
  // Bars are the day's high points, so they go first, but never crowd out
  // every timed event: with some of those, bars get at most half the room.
  const barRoom = events.length > 0 && !fitsAll ? Math.max(1, Math.floor(room / 2)) : room;
  const shownBars = bars.slice(0, Math.min(barRoom, room));
  const shownEvents = pick(events, room - shownBars.length, now, isToday);
  const hidden = total - shownBars.length - shownEvents.length;
  const weekend = index >= 5;
  return (
    <button
      type="button"
      onClick={() => onOpen(day)}
      className={`flex min-h-0 min-w-0 flex-col rounded-2xl px-3 pb-2 pt-2 text-left ${isToday ? "bg-primary/10 ring-2 ring-primary/60" : weekend ? "bg-foreground/[0.05] dark:bg-white/[0.05]" : "bg-foreground/[0.02] dark:bg-white/[0.02]"}`}
    >
      <span className={`flex h-10 shrink-0 items-baseline gap-2 ${day < today ? "opacity-55" : ""}`}>
        <span className={`text-xl font-bold uppercase tracking-wide ${isToday ? "text-primary" : "text-muted-foreground"}`}>{weekdayShort(day)}</span>
        <span className={`font-serif text-3xl font-semibold tabular-nums ${isToday ? "text-primary" : ""}`}>{dayNumber(day)}</span>
        {isToday && <span className="ml-auto self-center rounded-full bg-primary px-3 py-0.5 text-sm font-bold uppercase tracking-wider text-primary-foreground">Today</span>}
      </span>
      <div ref={ref} className={`flex min-h-0 w-full flex-1 flex-col overflow-hidden ${day < today ? "opacity-60" : ""}`}>
        {shownBars.map(bar => (
          <div key={bar.event.id} style={{ height: rowHeight }} className="flex shrink-0 items-center py-1">
            <BarPill
              bar={{ event: bar.event, openStart: bar.from < index || bar.openStart, openEnd: bar.to > index || bar.openEnd }}
              colors={colors}
              className="h-full w-full text-lg"
            />
          </div>
        ))}
        {shownEvents.map(event => (
          <div key={event.id} style={{ height: rowHeight }} className="flex shrink-0 items-center py-0.5">
            <EventLine event={event} colors={colors} now={now} />
          </div>
        ))}
        {hidden > 0 && <MoreLine hidden={hidden} />}
        {total === 0 && !loading && <span className="px-1 pt-1 text-lg font-medium text-muted-foreground">Free</span>}
      </div>
    </button>
  );
}

/** The eighth card on a tall screen: the other week's high points, tap to go there. */
function OtherWeekCard({ week, colors, label, onGo }: { week: Week; colors: Map<string, CalendarColor>; label: string; onGo: () => void }) {
  const [ref, height] = useHeight<HTMLDivElement>();
  const count = week.bars.length + week.timed.reduce((sum, list) => sum + list.length, 0);
  const rowHeight = 40;
  const fit = height === 0 ? week.bars.length : Math.max(0, Math.floor(height / rowHeight));
  return (
    <button type="button" onClick={onGo} className="flex min-h-0 min-w-0 flex-col rounded-2xl border-2 border-dashed border-foreground/15 px-3 pb-2 pt-2 text-left active:bg-foreground/5">
      <span className="flex h-10 shrink-0 items-center gap-2">
        <span className="text-xl font-bold uppercase tracking-wide text-muted-foreground">{label}</span>
        <ChevronRight className="ml-auto h-6 w-6 text-primary" />
      </span>
      <span className="shrink-0 text-lg font-semibold">{rangeLabel(week.days)} · {count === 0 ? "nothing yet" : `${count} ${count === 1 ? "event" : "events"}`}</span>
      <div ref={ref} className="mt-1 flex min-h-0 w-full flex-1 flex-col overflow-hidden">
        {week.bars.slice(0, fit).map(bar => {
          const color = colorOf(colors, bar.event.calendar);
          const when = bar.from === bar.to ? weekdayShort(week.days[bar.from]) : `${weekdayShort(week.days[bar.from])}–${weekdayShort(week.days[bar.to])}`;
          return (
            <span key={bar.event.id} style={{ height: rowHeight }} className="flex shrink-0 items-center gap-2.5">
              <span className={`h-6 w-1.5 shrink-0 rounded-full ${color.dot}`} />
              <span className={`w-[5.75rem] shrink-0 text-base font-bold ${color.text}`}>{when}</span>
              <span className="min-w-0 flex-1 truncate text-lg font-semibold">{bar.event.title}</span>
            </span>
          );
        })}
      </div>
    </button>
  );
}

/**
 * Row heights for the day cards, two days a row: today's row gets the most
 * room, rows already over the least.
 */
function tallRows(days: string[], today: string): string {
  return [0, 2, 4, 6].map(first => {
    const pair = days.slice(first, first + 2);
    if (pair.includes(today)) return "minmax(0, 1.6fr)";
    if (pair.every(day => day < today)) return "minmax(0, 0.75fr)";
    return "minmax(0, 1fr)";
  }).join(" ");
}

// ---------------------------------------------------------------------------
// One day, everything in it
// ---------------------------------------------------------------------------

function DaySheet({ day, week, colors, now, today, shape, kit, onClose }: {
  day: string; week: Week; colors: Map<string, CalendarColor>; now: Date; today: string; shape: Shape; kit: CalendarKit; onClose: () => void;
}) {
  const index = week.days.indexOf(day);
  const rowHeight = shape.compact ? 52 : 64;
  const rows = useMemo<PagedRow[]>(() => {
    if (index < 0) return [];
    const result: PagedRow[] = [];
    for (const bar of barsOn(week, index)) {
      const { first, last } = eventSpan(bar.event);
      const color = colorOf(colors, bar.event.calendar);
      const when = first === last ? "All day"
        : last === day ? "Ends today"
        : `Until ${new Date(`${last}T12:00:00`).toLocaleDateString(undefined, { weekday: "short" })}`;
      result.push({
        key: `bar-${bar.event.id}`,
        height: rowHeight,
        node: (
          <div className="flex w-full min-w-0 items-center gap-4">
            <span className={`h-10 w-2 shrink-0 rounded-full ${color.dot}`} />
            <span className={`w-32 shrink-0 text-lg font-bold ${color.text}`}>{when}</span>
            <span className="min-w-0 flex-1 truncate text-2xl font-semibold">{bar.event.title}</span>
            <span className="max-w-[8rem] shrink-0 truncate text-base font-semibold text-muted-foreground">{bar.event.calendar}</span>
          </div>
        ),
      });
    }
    for (const event of week.timed[index]) {
      const color = colorOf(colors, event.calendar);
      const status = statusOf(event, now);
      result.push({
        key: event.id,
        height: rowHeight,
        node: (
          <div className={`flex w-full min-w-0 items-center gap-4 ${status === "past" ? "opacity-45" : ""}`}>
            <span className={`h-10 w-2 shrink-0 rounded-full ${color.dot}`} />
            <span className={`w-32 shrink-0 text-lg font-bold tabular-nums ${color.text}`}>{status === "now" ? "Now" : timeLabel(event.start)}</span>
            <span className="min-w-0 flex-1 truncate text-2xl font-semibold">{event.title}</span>
            <span className="max-w-[8rem] shrink-0 truncate text-base font-semibold text-muted-foreground">{event.calendar}</span>
          </div>
        ),
      });
    }
    return result;
  }, [week, index, colors, now, day, rowHeight]);

  const heading = day === today ? "Today"
    : new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
  return (
    <div className="absolute inset-0 z-10 flex flex-col rounded-[1.75rem] bg-white/95 px-6 pb-4 pt-3 shadow-2xl backdrop-blur-2xl dark:bg-neutral-950/92" role="dialog" aria-label={heading}>
      <div className="flex h-14 shrink-0 items-center gap-3">
        <CalendarDays className="h-7 w-7 text-primary" />
        <h2 className="min-w-0 flex-1 truncate text-2xl font-bold">{heading}</h2>
        <button type="button" onClick={onClose} className="flex h-12 min-w-12 items-center justify-center gap-2 rounded-2xl bg-muted/80 px-4 text-lg font-bold active:bg-muted" aria-label="Close">
          <X className="h-6 w-6" /> Close
        </button>
      </div>
      {rows.length === 0
        ? <p className="py-2 text-xl text-muted-foreground">Nothing on the calendar.</p>
        : <kit.PagedList rows={rows} resetKey={day} pager={shape.compact ? (shape.wide ? "side" : "compact") : "below"} />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// The tab
// ---------------------------------------------------------------------------

export function CalendarTab({ calendar, today, now, shape, kit }: {
  calendar: KioskCalendar; today: string; now: Date; shape: Shape; kit: CalendarKit;
}) {
  const [offset, setOffset] = useState(0);
  const [openDay, setOpenDay] = useState<string | null>(null);
  useEffect(() => { setOffset(0); setOpenDay(null); }, [today]);

  const colors = useMemo(() => calendarColors(calendar), [calendar]);
  const thisMonday = mondayOf(today);
  const weeks = useMemo(
    () => [layoutWeek(calendar.events, thisMonday), layoutWeek(calendar.events, addDays(thisMonday, 7))],
    [calendar.events, thisMonday],
  );
  const week = weeks[offset];
  const pending = calendar.pending ?? [];
  const nothingYet = pending.length > 0 && calendar.events.length === 0;

  if (!calendar.configured) {
    return (
      <section className={`flex h-full flex-col rounded-[1.75rem] px-6 py-4 ${kit.GLASS}`}>
        <p className="py-2 text-xl text-muted-foreground">No calendar is connected yet. Ask whoever set up this screen to add one.</p>
      </section>
    );
  }

  const go = (next: number) => { setOffset(next); setOpenDay(null); };
  const navButton = "flex h-12 shrink-0 items-center justify-center gap-1 rounded-2xl px-4 text-lg font-bold disabled:opacity-35";
  return (
    <section className={`relative flex h-full flex-col rounded-[1.75rem] ${shape.compact ? "px-4 pb-2 pt-2" : "px-5 pb-3 pt-3"} ${kit.GLASS}`}>
      <div className={`flex shrink-0 items-center gap-3 ${shape.compact ? "h-12" : "h-14"}`}>
        <h2 className="flex min-w-0 shrink-0 items-baseline gap-3">
          <span className="text-2xl font-bold">{offset === 0 ? "This week" : "Next week"}</span>
          <span className="text-xl font-semibold text-muted-foreground">{rangeLabel(week.days)}</span>
        </h2>
        <Legend colors={colors} />
        <div className="ml-auto flex shrink-0 gap-2">
          <button type="button" disabled={offset === 0} onClick={() => go(0)} className={`${navButton} bg-muted/70 active:bg-muted`} aria-label="This week">
            <ChevronLeft className="h-6 w-6" />{!shape.compact && <span>Back</span>}
          </button>
          <button type="button" disabled={offset === 1} onClick={() => go(1)} className={`${navButton} bg-primary text-primary-foreground active:bg-primary/90`} aria-label="Next week">
            {!shape.compact && <span>Next</span>}<ChevronRight className="h-6 w-6" />
          </button>
        </div>
      </div>

      {calendar.failedCalendars.length > 0 && (
        <p className="mb-2 shrink-0 truncate rounded-2xl bg-amber-100 px-4 py-2 text-lg font-semibold text-amber-900 dark:bg-amber-500/20 dark:text-amber-200">
          Couldn't load: {calendar.failedCalendars.join(", ")}
        </p>
      )}
      {pending.length > 0 && !nothingYet && (
        <p className="mb-2 flex shrink-0 items-center gap-2 truncate rounded-2xl bg-sky-100 px-4 py-2 text-lg font-semibold text-sky-900 dark:bg-sky-500/20 dark:text-sky-100">
          <Loader2 className="h-5 w-5 shrink-0 animate-spin" /> Still loading {pending.join(", ")}…
        </p>
      )}

      {nothingYet ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 text-center" role="status">
          <Loader2 className="h-12 w-12 animate-spin text-primary" />
          <p className="text-3xl font-bold">Loading calendar…</p>
          <p className="max-w-xl text-xl text-muted-foreground">Getting {pending.join(" and ")}. This takes a few seconds after HomeHub updates.</p>
        </div>
      ) : shape.wide ? (
        <WideWeek week={week} colors={colors} now={now} today={today} shape={shape} loading={pending.length > 0} onOpen={setOpenDay} />
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-2 gap-2.5" style={{ gridTemplateRows: tallRows(week.days, today) }}>
          {week.days.map((day, index) => (
            <DayCard key={day} day={day} index={index} week={week} colors={colors} now={now} today={today} shape={shape} loading={pending.length > 0} onOpen={setOpenDay} />
          ))}
          <OtherWeekCard week={weeks[1 - offset]} colors={colors} label={offset === 0 ? "Next week" : "This week"} onGo={() => go(1 - offset)} />
        </div>
      )}

      {openDay && <DaySheet day={openDay} week={week} colors={colors} now={now} today={today} shape={shape} kit={kit} onClose={() => setOpenDay(null)} />}
    </section>
  );
}
