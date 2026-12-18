import { FitText } from "./KioskFitText";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Bell, Briefcase, Bus, CalendarDays, Check, ChevronLeft, ChevronRight, Loader2, X } from "lucide-react";
import { getLocalDateOnly } from "@/lib/dateOnly";
import { personVars } from "@/lib/personColors";
import { CALENDAR_TYPE, SMALLEST_TYPE, WEEK_START_STEP, fitDayRows, shortTime } from "./kioskCalendarFit";

/**
 * The wall screen's Calendar tab, readable from across the room. Wide
 * screens show a Monday-based week: all-day and multi-day things are bars
 * along the top, today is ringed, what's over is dimmed, and each day shows
 * what fits plus "+N more". Portrait shows one large list from today to the
 * end of next week on a solid card, a page at a time. Every calendar has its
 * own colour, what starts within the hour stands out, nothing scrolls, and
 * tapping a day opens all of it.
 */

/** Someone an event is for (lib/calendarPeople.ts on the server), drawn in their colour. */
export interface EventPerson { id: string; name: string; color: string; initials: string }

/**
 * `kind`: work events show quieter (lib/calendarSorting.ts on the server).
 * `people`: who it's for, the main person first (or just "Family", id
 * "family", when it's for everyone); an event with people takes the main
 * person's colour instead of its calendar's. `calendars`: every calendar it was on, when the same
 * event was on several (shown once). All three are missing from older servers.
 */
export interface KioskEvent {
  id: string; title: string; start: string; end: string | null; allDay: boolean; calendar: string;
  kind?: "family" | "work"; people?: EventPerson[]; calendars?: string[];
  /** A parent's travel time for the series ("Leave by 3:40"); missing or null = none. */
  travelMinutes?: number | null;
  /** A parent marked the series "count down to this" (the server lists it in `countdowns`). */
  countDown?: boolean;
}

export function isWorkEvent(event: KioskEvent): boolean {
  return event.kind === "work";
}

/** Work events stay readable but step back: a small briefcase, a muted title. Family ones keep full weight. */
export function WorkMark({ className = "h-4 w-4" }: { className?: string }) {
  return <Briefcase className={`shrink-0 text-muted-foreground ${className}`} aria-label="Work" />;
}
export const WORK_TITLE = "font-normal text-muted-foreground";
export interface KioskCalendar {
  configured: boolean;
  events: KioskEvent[];
  failedCalendars: string[];
  /** Calendars still downloading for the first time (right after a server restart). Missing from older servers. */
  pending?: string[];
  /** A calendar link has failed for hours: a parent should check it. Missing from older servers. */
  needsParent?: boolean;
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
  /** For a person's colours: CSS variables to set on the row (the classes above read them). */
  vars?: React.CSSProperties;
}

/** A thin dark outline, so a pale colour (lime, baby blue) still shows as a dot or mark on light glass. */
const PALE_EDGE = "shadow-[0_0_0_1px_rgba(0,0,0,0.28)] dark:shadow-[0_0_0_1px_rgba(255,255,255,0.3)]";

/**
 * Classes that read a person's colours from personVars (lib/personColors.ts).
 * Text uses readable "ink" shades. By night, marks, washes and rings use the
 * night ink too: a deep colour (the Family navy) is otherwise invisible on
 * dark glass.
 */
const PERSON_CLASSES: Omit<CalendarColor, "vars"> = {
  dot: `bg-[var(--pc)] dark:bg-[var(--pc-ink-dark)] ${PALE_EDGE}`,
  text: "text-[var(--pc-ink)] dark:text-[var(--pc-ink-dark)]",
  soft: "bg-[color-mix(in_srgb,var(--pc)_24%,transparent)] dark:bg-[color-mix(in_srgb,var(--pc-ink-dark)_22%,transparent)]",
  edge: "border-[var(--pc)] dark:border-[var(--pc-ink-dark)]",
  bar: "bg-[var(--pc)] text-[var(--pc-fg)]",
  ring: "ring-[var(--pc)] dark:ring-[var(--pc-ink-dark)]",
};

/**
 * A start time sitting on its event's coloured wash. The person ink is made
 * for the bare page (4.5:1 on white or night grey); the wash behind it costs
 * about a third of that, so the time is drawn a little deeper by day and a
 * little lighter by night (still the person's hue).
 */
function timeInk(color: CalendarColor): string {
  return color.vars
    ? "text-[color-mix(in_srgb,var(--pc-ink)_70%,black)] dark:text-[color-mix(in_srgb,var(--pc-ink-dark)_65%,white)]"
    : color.text;
}

/** A person's dot (legend, PeopleDots): their colour by day, their night ink by night, like the events. */
const PERSON_DOT = "bg-[var(--pc)] dark:bg-[var(--pc-ink-dark)]";

// Bars carry white text, so each bar shade reads at 4.5:1 or better by day and by night.
const PALETTE: CalendarColor[] = [
  { dot: "bg-teal-500", text: "text-teal-700 dark:text-teal-300", soft: "bg-teal-500/15 dark:bg-teal-400/20", edge: "border-teal-500", bar: "bg-teal-700 text-white", ring: "ring-teal-500" },
  { dot: "bg-violet-500", text: "text-violet-700 dark:text-violet-300", soft: "bg-violet-500/15 dark:bg-violet-400/20", edge: "border-violet-500", bar: "bg-violet-600 text-white", ring: "ring-violet-500" },
  { dot: "bg-amber-500", text: "text-amber-700 dark:text-amber-300", soft: "bg-amber-500/18 dark:bg-amber-400/20", edge: "border-amber-500", bar: "bg-amber-700 text-white", ring: "ring-amber-500" },
  { dot: "bg-rose-500", text: "text-rose-700 dark:text-rose-300", soft: "bg-rose-500/15 dark:bg-rose-400/20", edge: "border-rose-500", bar: "bg-rose-600 text-white", ring: "ring-rose-500" },
  { dot: "bg-sky-500", text: "text-sky-700 dark:text-sky-300", soft: "bg-sky-500/15 dark:bg-sky-400/20", edge: "border-sky-500", bar: "bg-sky-700 text-white", ring: "ring-sky-500" },
  { dot: "bg-fuchsia-500", text: "text-fuchsia-700 dark:text-fuchsia-300", soft: "bg-fuchsia-500/15 dark:bg-fuchsia-400/20", edge: "border-fuchsia-500", bar: "bg-fuchsia-600 text-white", ring: "ring-fuchsia-500" },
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

/**
 * An event's colours: its main person's when it has people (so each kid's
 * things are visibly theirs, and an event for everyone is the Family colour),
 * else its calendar's. One colour, never a mix; others show as PeopleDots.
 */
export function colorOf(colors: Map<string, CalendarColor>, item: string | KioskEvent): CalendarColor {
  if (typeof item !== "string" && item.people && item.people.length > 0) {
    return { ...PERSON_CLASSES, vars: personVars([item.people[0].color]) as React.CSSProperties };
  }
  return colors.get(typeof item === "string" ? item : item.calendar) ?? PALETTE[0];
}

/**
 * Small dots for the event's other people (the main one is already its
 * colour), each in that person's colour.
 */
export function PeopleDots({ event, className = "h-3 w-3" }: { event: KioskEvent; className?: string }) {
  const others = (event.people ?? []).slice(1);
  if (others.length === 0) return null;
  return (
    <span className="flex shrink-0 items-center -space-x-1" aria-label={`Also ${others.map(person => person.name).join(", ")}`}>
      {others.slice(0, 4).map(person => (
        <span key={person.id} className={`${className} rounded-full ring-2 ring-white/80 dark:ring-black/40 ${PERSON_DOT} ${PALE_EDGE}`} style={personVars([person.color]) as React.CSSProperties} />
      ))}
    </span>
  );
}

/** The day view's right-hand label: who it's for, else which calendar(s) it came from. */
function whoOrWhere(event: KioskEvent): string {
  if (event.people && event.people.length > 0) return event.people.map(person => person.name).join(", ");
  return (event.calendars && event.calendars.length > 1 ? event.calendars : [event.calendar]).join(", ");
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

/**
 * What an event's time column says on `day`, the same everywhere on the wall
 * screen (Home and Calendar): a trip or all-day event says "All day", "Starts"
 * or "Last day"; a timed one says "Now" while it's on, otherwise its start.
 */
export function eventWhen(event: KioskEvent, day: string, now: Date): string {
  if (isBar(event)) {
    const { first, last } = eventSpan(event);
    return first === last ? "All day" : last === day ? "Last day" : first === day ? "Starts" : "All day";
  }
  return statusOf(event, now) === "now" ? "Now" : timeLabel(event.start);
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
  return layoutDays(events, Array.from({ length: 7 }, (_, index) => addDays(monday, index)));
}

function layoutDays(events: KioskEvent[], days: string[]): Week {
  const lastIndex = days.length - 1;
  const timed: KioskEvent[][] = days.map(() => []);
  const bars: Bar[] = [];
  for (const event of events) {
    const { first, last } = eventSpan(event);
    if (last < days[0] || first > days[lastIndex]) continue;
    if (isBar(event)) {
      const from = first < days[0] ? 0 : days.indexOf(first);
      const to = last > days[lastIndex] ? lastIndex : days.indexOf(last);
      if (from < 0 || to < 0) continue;
      bars.push({ event, from, to, lane: 0, openStart: first < days[0], openEnd: last > days[lastIndex] });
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

interface Size { width: number; height: number }

/** An element's size, kept current; null until it has been measured (0 is a real answer on a very short window). */
function useSize<T extends HTMLElement>(): [React.RefObject<T | null>, Size | null] {
  const ref = useRef<T | null>(null);
  const [size, setSize] = useState<Size | null>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const update = () => setSize(current => (
      current && current.width === element.clientWidth && current.height === element.clientHeight
        ? current
        : { width: element.clientWidth, height: element.clientHeight }
    ));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, size];
}

let textCanvas: CanvasRenderingContext2D | null | undefined;
/** A title's width at `px` in the page's own font (0 where there's no canvas). */
function textWidth(text: string, px: number): number {
  if (textCanvas === undefined) textCanvas = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
  if (!textCanvas) return 0;
  textCanvas.font = `400 ${px}px ${getComputedStyle(document.body).fontFamily}`;
  return textCanvas.measureText(text).width;
}

/**
 * Lines a title needs (1 to 3; past three is the "…" last resort) in `width`
 * px, with spare room for where words break. The paged lists (portrait, the
 * day sheet) need each row's height before it's drawn, so they ask this; a
 * longer title just leaves fewer rows on the page (owner, 2026-12-17: nothing
 * cut off).
 */
function titleLines(text: string, px: number, width: number): 1 | 2 | 3 {
  return Math.min(3, linesAt(text, px, width)) as 1 | 2 | 3;
}

/** As `titleLines`, but 4 means "more than three". */
function linesAt(text: string, px: number, width: number): 1 | 2 | 3 | 4 {
  if (width <= 0) return 1;
  const across = textWidth(text, px);
  return across <= width * 0.9 ? 1 : across <= width * 1.75 ? 2 : across <= width * 2.55 ? 3 : 4;
}

/** Bumps once the web fonts have loaded, so measured titles are measured again in the real font. */
function useFontsReady(): boolean {
  const [ready, setReady] = useState(() => typeof document === "undefined" || !document.fonts || document.fonts.status === "loaded");
  useEffect(() => {
    if (ready || !document.fonts) return;
    let live = true;
    void document.fonts.ready.then(() => { if (live) setReady(true); });
    return () => { live = false; };
  }, [ready]);
  return ready;
}

// ---------------------------------------------------------------------------
// Pieces
// ---------------------------------------------------------------------------

/** The "+N more" line on a very short window (where the day sheet's pager is slim too). */
const SMALL_MORE_HEIGHT = 28;

function MoreLine({ hidden, height, small = false }: { hidden: number; height: number; small?: boolean }) {
  return (
    <span style={{ height }} className={`flex shrink-0 items-center gap-0.5 whitespace-nowrap px-1 font-medium text-primary ${small ? "text-base" : "text-lg"}`}>
      +{hidden} more <ChevronRight className={small ? "h-4 w-4" : "h-5 w-5"} />
    </span>
  );
}

function BarPill({ bar, colors, className = "" }: { bar: Pick<Bar, "event" | "openStart" | "openEnd">; colors: Map<string, CalendarColor>; className?: string }) {
  const color = colorOf(colors, bar.event);
  const rounding = `${bar.openStart ? "rounded-l-sm" : "rounded-l-xl"} ${bar.openEnd ? "rounded-r-sm" : "rounded-r-xl"}`;
  return (
    <span style={color.vars} className={`flex min-w-0 items-center gap-1.5 px-3 font-normal shadow-sm ${color.bar} ${rounding} ${isWorkEvent(bar.event) ? "opacity-70" : ""} ${className}`}>
      {bar.openStart && <ChevronLeft className="-ml-1.5 h-4 w-4 shrink-0 opacity-80" />}
      <PeopleDots event={bar.event} className="h-2.5 w-2.5" />
      {isWorkEvent(bar.event) && <Briefcase className="h-3.5 w-3.5 shrink-0 opacity-80" aria-label="Work" />}
      <FitText className="min-w-0 flex-1" min={0.75} oneLine>{bar.event.title}</FitText>
      {bar.openEnd && <ChevronRight className="-mr-1.5 h-4 w-4 shrink-0 opacity-80" />}
    </span>
  );
}

/**
 * One timed event as a block (the week grid): a soft wash and a solid edge in
 * its main person's colour, the start time in that colour and the title in
 * regular weight after it, wrapping to two lines, or three in a day with
 * the room (owner, 2026-12-15: times back, nothing cut off). The type step (CALENDAR_TYPE) is the week's, so a
 * busy day makes every day a little smaller rather than hiding things. Now
 * and soon get a ring; `data-fit-line` is what the fit checks for a third line.
 */
function EventBlock({ event, colors, now, dayPast = false, level, lines = 2 }: { event: KioskEvent; colors: Map<string, CalendarColor>; now: Date; dayPast?: boolean; level: number; lines?: 2 | 3 }) {
  const color = colorOf(colors, event);
  const status = statusOf(event, now);
  const highlight = status === "now" || status === "soon";
  const work = isWorkEvent(event);
  const type = CALENDAR_TYPE[level];
  return (
    <div
      style={color.vars}
      className={`relative flex min-w-0 items-start gap-1 overflow-hidden rounded-lg py-1 pl-2.5 pr-1.5 ${work ? "bg-muted/35" : color.soft} ${status === "past" && !dayPast ? "opacity-45" : ""} ${highlight ? `ring-2 ring-inset ${color.ring}` : ""}`}
      title={`${timeLabel(event.start)} ${event.title}`}
    >
      <span className={`absolute inset-y-0 left-0 w-1 ${color.dot} ${work ? "opacity-60" : ""}`} aria-hidden="true" />
      <p data-fit-line className={`${lines === 3 ? "line-clamp-3" : "line-clamp-2"} min-w-0 flex-1 break-words font-normal ${type.title} ${work ? "text-muted-foreground" : "text-foreground"}`}>
        <span className={`mr-1.5 whitespace-nowrap tabular-nums ${work ? "text-muted-foreground" : timeInk(color)}`}>
          <span className="sr-only">{status === "now" ? "Now" : timeLabel(event.start)}</span>
          <span aria-hidden="true">{status === "now" ? "Now" : shortTime(new Date(event.start))}</span>
        </span>
        {work && <WorkMark className={`mr-1 inline-block align-[-0.1em] ${type.icon}`} />}
        {event.title}
      </p>
      <PeopleDots event={event} className="mt-[0.4em] h-2.5 w-2.5" />
    </div>
  );
}

/**
 * Who and what the colours mean: each person with events this week in their
 * colour, then the calendars whose events have nobody in particular.
 */
interface LegendEntries { people: EventPerson[]; calendars: [string, CalendarColor][] }

/** What the legend lists, or null when there's only one colour to explain. */
function legendEntries(colors: Map<string, CalendarColor>, events: KioskEvent[]): LegendEntries | null {
  const people = new Map<string, EventPerson>();
  const calendars = new Set<string>();
  for (const event of events) {
    if (event.people && event.people.length > 0) for (const person of event.people) people.set(person.id, person);
    else calendars.add(event.calendar);
  }
  const shownCalendars = [...colors].filter(([name]) => calendars.has(name));
  if (people.size + shownCalendars.length < 2) return null;
  return { people: [...people.values()], calendars: shownCalendars };
}

/** `wrap`: a narrow portrait screen, where the legend is the heading and wraps rather than cutting names to a letter. */
function Legend({ entries, wrap = false }: { entries: LegendEntries; wrap?: boolean }) {
  const { people, calendars: shownCalendars } = entries;
  return (
    <ul className={wrap ? "flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-1" : "flex min-w-0 flex-1 items-center justify-center gap-4 overflow-hidden"} aria-label="Colours">
      {people.map(person => (
        <li key={`p-${person.id}`} className="flex min-w-0 items-center gap-2 text-lg font-normal">
          <span className={`h-4 w-4 shrink-0 rounded-full ${PERSON_DOT} ${PALE_EDGE}`} style={personVars([person.color]) as React.CSSProperties} />
          <FitText className="max-w-[9rem]" min={0.7}>{person.name}</FitText>
        </li>
      ))}
      {shownCalendars.map(([name, color]) => (
        <li key={`c-${name}`} className="flex min-w-0 items-center gap-2 text-lg font-normal">
          <span className={`h-4 w-4 shrink-0 rounded-full ${color.dot}`} />
          <FitText className="max-w-[9rem]" min={0.7}>{name}</FitText>
        </li>
      ))}
    </ul>
  );
}

// ---------------------------------------------------------------------------
// Wide: seven columns
// ---------------------------------------------------------------------------

function WideWeek({ week, colors, now, today, shape, tight, loading, onOpen }: {
  week: Week; colors: Map<string, CalendarColor>; now: Date; today: string; shape: Shape;
  /** A very short window (a laptop's browser with toolbars): no bar lanes, bars go into the days instead. */
  tight: boolean; loading: boolean; onOpen: (day: string) => void;
}) {
  const maxLanes = tight ? 0 : shape.compact ? 1 : shape.short ? 2 : 3;
  const lanes = Math.min(maxLanes, week.lanes);
  const laneHeight = shape.compact ? 30 : 36;
  // The type every day wears: the smallest step any day needed (see CALENDAR_TYPE).
  const startLevel = tight ? WEEK_START_STEP + 3 : (week.days.length <= 2 ? 0 : WEEK_START_STEP) + (shape.compact ? 1 : 0);
  const [needs, setNeeds] = useState<Record<string, number>>({});
  const reportNeed = useCallback((day: string, level: number) => setNeeds(old => old[day] === level ? old : { ...old, [day]: level }), []);
  const level = Math.min(SMALLEST_TYPE, Math.max(startLevel, ...week.days.map(day => needs[day] ?? startLevel)));
  const todayIndex = week.days.indexOf(today);
  return (
    <div
      className="grid min-h-0 min-w-0 flex-1 gap-x-1"
      style={{
        gridTemplateColumns: `repeat(${week.days.length}, minmax(0, 1fr))`,
        gridTemplateRows: `auto ${lanes > 0 ? `repeat(${lanes}, ${laneHeight}px) ` : ""}minmax(0, 1fr)`,
      }}
    >
      {week.days.map((day, index) => {
        const isToday = day === today;
        const weekend = week.days.length === 7 && index >= 5;
        return (
          <div
            key={`bg-${day}`}
            style={{ gridColumn: index + 1, gridRow: "1 / -1" }}
            className={`rounded-xl ${isToday ? "bg-primary/10 ring-2 ring-primary/60" : weekend ? "bg-foreground/[0.04] dark:bg-white/[0.04]" : ""}`}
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
            className={`flex min-w-0 items-center justify-center gap-1.5 px-1 ${tight ? "h-7" : "h-8"} ${day < today ? "opacity-55" : ""}`}
          >
            <span className={`whitespace-nowrap font-medium uppercase tracking-wide ${tight ? "text-sm" : "text-base"} ${isToday ? "text-primary" : "text-muted-foreground"}`}>{weekdayShort(day)}</span>
            <span className={`font-normal tabular-nums ${tight ? "text-base" : "text-lg"} ${isToday ? "text-primary" : "text-muted-foreground"}`}>{dayNumber(day)}</span>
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
          className="flex min-w-0 items-center px-0.5 py-[2px]"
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
          level={level}
          barHeight={shape.compact || tight ? 32 : 38}
          small={tight}
          loading={loading}
          onOpen={onOpen}
          onNeed={reportNeed}
        />
      ))}
    </div>
  );
}

interface DayFit { key: string; need: number; lines: 2 | 3; bars: number; from: number; to: number; hidden: number }

/**
 * One day of the week grid. Invisible copies of every row (the measurers,
 * titles wrapping to three lines and to two) say how tall each one is at the
 * week's type and whether any title wanted more lines. A day whose titles all
 * fit in three lines with room to spare shows them that way (a wide monitor
 * keeps its large type instead of stepping down for width); otherwise it asks
 * the week for a smaller step until it all fits (`onNeed`), and only at the
 * smallest step keeps what fits at two lines plus "+N more".
 */
function DayColumn({ day, index, week, lanes, colors, now, today, level, barHeight, small, loading, onOpen, onNeed }: {
  day: string; index: number; week: Week; lanes: number; colors: Map<string, CalendarColor>; now: Date; today: string;
  level: number; barHeight: number; small: boolean; loading: boolean; onOpen: (day: string) => void; onNeed: (day: string, level: number) => void;
}) {
  const [ref, size] = useSize<HTMLDivElement>();
  const measurer = useRef<HTMLDivElement>(null);
  const measurer3 = useRef<HTMLDivElement>(null);
  const events = week.timed[index];
  // Bars that didn't get a lane along the top go into the day itself, when there's room.
  const extraBars = barsOn(week, index).filter(bar => bar.lane >= lanes);
  // The day's events start right under its own bars, not under every lane the week needs.
  const lanesUsed = barsOn(week, index).reduce((most, bar) => bar.lane < lanes ? Math.max(most, bar.lane + 1) : most, 0);
  const isToday = day === today;
  const dayPast = day < today;
  // Today keeps what's still to come over what's already over, so the next thing is never hidden.
  const firstUpcoming = isToday ? Math.max(0, events.findIndex(event => statusOf(event, now) !== "past")) : 0;
  const moreHeight = small ? SMALL_MORE_HEIGHT : CALENDAR_TYPE[level].more;
  // What's measured; the day's own step starts again whenever it changes.
  const content = JSON.stringify([size?.width, size?.height, extraBars.map(bar => [bar.event.id, bar.event.title]), events.map(event => [event.id, event.title, event.start, statusOf(event, now) === "now"])]);
  const [fit, setFit] = useState<DayFit | null>(null);
  const own = fit && fit.key.startsWith(content) ? fit.need : 0;
  const key = `${content}|${level}|${firstUpcoming}`;
  useEffect(() => { onNeed(day, own); }, [day, own, onNeed]);
  useLayoutEffect(() => {
    if (!measurer.current || !measurer3.current || !size) return;
    const measure = (box: HTMLElement) => {
      const rows = [...box.children] as HTMLElement[];
      const barHeights = rows.slice(0, extraBars.length).map(row => row.offsetHeight);
      const eventHeights = rows.slice(extraBars.length).map(row => row.offsetHeight);
      const clamped = [...box.querySelectorAll<HTMLElement>("[data-fit-line]")].some(line => line.scrollHeight > line.clientHeight + 1);
      const total = [...barHeights, ...eventHeights].reduce((sum, height) => sum + height, 0);
      return { barHeights, eventHeights, clamped, total };
    };
    const two = measure(measurer.current);
    const three = measure(measurer3.current);
    // Three lines when every title is whole that way and the day still has room.
    const whole = !three.clamped && three.total <= size.height;
    const need = !whole && level < SMALLEST_TYPE ? Math.max(own, level + 1) : own;
    // At the smallest step: three lines if they fit (fewer "…"), else two and "+N more".
    const lines: 2 | 3 = whole || three.total <= size.height ? 3 : 2;
    const used = lines === 3 ? three : two;
    const rowsFit = fitDayRows({ barHeights: used.barHeights, eventHeights: used.eventHeights, room: size.height, moreHeight, start: firstUpcoming });
    const next: DayFit = { key, need, lines, ...rowsFit };
    setFit(old => old && old.key === next.key && old.need === next.need && old.lines === next.lines && old.bars === next.bars && old.from === next.from && old.to === next.to ? old : next);
  });
  // Until measured: everything (the column clips it), for one frame at most.
  const shown = fit && fit.key === key ? fit : { lines: 2 as const, bars: extraBars.length, from: 0, to: events.length, hidden: 0 };
  const barRow = (bar: Bar) => (
    <div key={bar.event.id} style={{ height: barHeight }} className="flex shrink-0 items-center pb-1">
      <BarPill
        bar={{ event: bar.event, openStart: bar.from < index || bar.openStart, openEnd: bar.to > index || bar.openEnd }}
        colors={colors}
        className={`h-full w-full ${small ? "text-base" : "text-lg"}`}
      />
    </div>
  );
  const eventRow = (lines: 2 | 3) => (event: KioskEvent) => (
    <div key={event.id} className="shrink-0 pb-1">
      <EventBlock event={event} colors={colors} now={now} dayPast={dayPast} level={level} lines={lines} />
    </div>
  );
  return (
    <button
      type="button"
      onClick={() => onOpen(day)}
      style={{ gridColumn: index + 1, gridRow: `${lanesUsed + 2} / -1` }}
      className={`flex min-h-0 min-w-0 flex-col px-1 pb-1 pt-0.5 text-left ${dayPast ? "opacity-60 dark:opacity-75" : ""}`}
    >
      <div ref={ref} className="relative flex min-h-0 w-full flex-1 flex-col overflow-hidden">
        <div ref={measurer} className="pointer-events-none invisible absolute inset-x-0 top-0 flex flex-col" aria-hidden="true">
          {extraBars.map(barRow)}
          {events.map(eventRow(2))}
        </div>
        <div ref={measurer3} className="pointer-events-none invisible absolute inset-x-0 top-0 flex flex-col" aria-hidden="true">
          {extraBars.map(barRow)}
          {events.map(eventRow(3))}
        </div>
        {extraBars.slice(0, shown.bars).map(barRow)}
        {events.slice(shown.from, shown.to).map(eventRow(shown.lines))}
        {shown.hidden > 0 && <MoreLine hidden={shown.hidden} height={moreHeight} small={small || level >= WEEK_START_STEP + 2} />}
        {events.length === 0 && extraBars.length === 0 && !loading && week.bars.every(bar => bar.from > index || bar.to < index) && (
          <span className="px-1 pt-1 text-lg font-medium text-muted-foreground">Free</span>
        )}
      </div>
    </button>
  );
}

// ---------------------------------------------------------------------------
// Tall: one list, today to the end of next week
// ---------------------------------------------------------------------------

/** Row heights for the portrait list (big enough to read across a kitchen) and the title's sizes, largest first. */
const AGENDA = { normal: { heading: 60, row: 68, pad: 26, px: [28, 24, 22] }, compact: { heading: 52, row: 58, pad: 22, px: [24, 22, 20] } };

/**
 * The portrait list's type and lines for one title: its own size on up to three lines, else a step or two
 * smaller (a long title on a small portrait screen), and only past that the "…" last resort.
 */
function agendaFit(text: string, size: typeof AGENDA.normal, width: number): { px: number; lines: 1 | 2 | 3; height: number } {
  let px = size.px[0];
  let lines = linesAt(text, px, width);
  for (const smaller of size.px.slice(1)) {
    if (lines <= 3) break;
    px = smaller;
    lines = linesAt(text, px, width);
  }
  const shown = Math.min(3, lines) as 1 | 2 | 3;
  return { px, lines: shown, height: Math.max(size.row, shown * Math.round(px * 1.25) + size.pad) };
}

/**
 * Portrait: what's coming, day by day, as one full-width list on a solid
 * card, a page at a time. Times sit in one column; titles are large; what's
 * already over today is left to the day sheet.
 */
function Agenda({ weeks, colors, now, today, shape, loading, kit, onOpen }: {
  weeks: Week[]; colors: Map<string, CalendarColor>; now: Date; today: string; shape: Shape; loading: boolean; kit: CalendarKit; onOpen: (day: string) => void;
}) {
  const size = shape.compact ? AGENDA.compact : AGENDA.normal;
  const [boxRef, box] = useSize<HTMLDivElement>();
  const fontsReady = useFontsReady();
  const rows = useMemo<PagedRow[]>(() => {
    const result: PagedRow[] = [];
    // What a title has across: the card's padding, the colour bar, the time column, the gaps (and a briefcase or dots).
    const titleRoom = (box?.width ?? 0) - 24 - 24 - 8 - (shape.compact ? 112 : 128) - 32;
    for (const week of weeks) {
      week.days.forEach((day, index) => {
        if (day < today) return;
        const isToday = day === today;
        const bars = barsOn(week, index);
        const timed = week.timed[index].filter(event => !isToday || statusOf(event, now) !== "past");
        const heading = isToday ? "Today" : day === addDays(today, 1) ? "Tomorrow"
          : new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { weekday: "long" });
        const date = new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" });
        result.push({
          key: `h-${day}`,
          height: size.heading,
          heading: true,
          node: (
            <button type="button" onClick={() => onOpen(day)} className="flex h-full w-full min-w-0 items-end gap-3 pb-2 text-left">
              <span className={`text-2xl font-medium uppercase tracking-wide ${isToday ? "text-primary" : "text-foreground"}`}>{heading}</span>
              <span className="text-xl font-medium text-foreground/70">{date}</span>
              <span className="mb-3 h-px min-w-0 flex-1 bg-foreground/15" aria-hidden="true" />
            </button>
          ),
        });
        const line = (key: string, event: KioskEvent, when: string, status: Status | null) => {
          const color = colorOf(colors, event);
          const work = isWorkEvent(event);
          const highlight = status === "now" || status === "soon";
          const extra = (work ? 40 : 0) + ((event.people?.length ?? 0) > 1 ? 40 : 0);
          const { px, lines, height } = agendaFit(event.title, size, titleRoom - extra);
          result.push({
            key,
            height,
            node: (
              <button type="button" onClick={() => onOpen(day)} style={color.vars} className={`flex h-[calc(100%-6px)] w-full min-w-0 items-center gap-4 rounded-2xl px-3 text-left ${highlight ? `${color.soft} ring-2 ring-inset ${color.ring}` : ""}`}>
                <span className={`h-9 w-2 shrink-0 rounded-full ${color.dot}`} />
                <span className={`shrink-0 font-normal tabular-nums ${shape.compact ? "w-28 text-xl" : "w-32 text-2xl"} ${highlight ? timeInk(color) : color.text}`}>{when}</span>
                {work && <Briefcase className="h-6 w-6 shrink-0 text-foreground/60" aria-label="Work" />}
                {/* Titles keep one column and wrap to up to three lines; the other people's dots follow the title. */}
                <span style={{ fontSize: px }} className={`${lines === 3 ? "line-clamp-3" : "line-clamp-2"} min-w-0 break-words leading-tight font-normal ${work ? "text-foreground/75" : "text-foreground"}`}>{event.title}</span>
                <PeopleDots event={event} className="h-4 w-4" />
              </button>
            ),
          });
        };
        for (const bar of bars) {
          line(`b-${day}-${bar.event.id}`, bar.event, eventWhen(bar.event, day, now), null);
        }
        for (const event of timed) {
          const status = statusOf(event, now);
          line(`t-${event.id}`, event, status === "now" ? "Now" : timeLabel(event.start), status);
        }
        if (bars.length + timed.length === 0) {
          result.push({ key: `free-${day}`, height: size.row, node: <span className="px-3 text-2xl font-medium text-foreground/70">{loading ? "Loading…" : isToday ? "Nothing else today" : "Free"}</span> });
        }
      });
    }
    return result;
    // fontsReady: measured again in the real font once it has loaded.
  }, [weeks, colors, now, today, size, shape.compact, loading, onOpen, box?.width, fontsReady]);
  return (
    <div ref={boxRef} className="flex min-h-0 flex-1 flex-col rounded-2xl bg-white/85 px-3 pb-2 dark:bg-neutral-900/80">
      <kit.PagedList rows={rows} resetKey={today} pager={shape.compact ? "compact" : "below"} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// One day, everything in it
// ---------------------------------------------------------------------------

function DaySheet({ day, week, colors, now, today, shape, tight, kit, onClose }: {
  day: string; week: Week; colors: Map<string, CalendarColor>; now: Date; today: string; shape: Shape; tight: boolean; kit: CalendarKit; onClose: () => void;
}) {
  const index = week.days.indexOf(day);
  // 60, not 64: a landscape tablet's sheet then holds six rows above its pager instead of five and a gap.
  const rowHeight = shape.compact ? 52 : 60;
  // A title that won't fit on one line gets a second, or a third (text-2xl, leading-tight: 30 px a line).
  const twoLineHeight = rowHeight + 26;
  const threeLineHeight = rowHeight + 56;
  const [sheetRef, sheet] = useSize<HTMLDivElement>();
  const fontsReady = useFontsReady();
  const rows = useMemo<PagedRow[]>(() => {
    if (index < 0) return [];
    const result: PagedRow[] = [];
    // The sheet's padding and Close rail, the colour bar, the time column, the label on the right and the gaps.
    const titleRoom = (sheet?.width ?? 0) - (tight ? 32 + 152 : 48) - 8 - 128 - 160 - 48;
    const linesOf = (event: KioskEvent) => titleLines(event.title, 24, titleRoom - (isWorkEvent(event) ? 36 : 0));
    const heightFor = (event: KioskEvent) => [rowHeight, rowHeight, twoLineHeight, threeLineHeight][linesOf(event)];
    const clamp = (event: KioskEvent) => (linesOf(event) === 3 ? "line-clamp-3" : "line-clamp-2");
    for (const bar of barsOn(week, index)) {
      const { first, last } = eventSpan(bar.event);
      const color = colorOf(colors, bar.event);
      const when = first === last ? "All day"
        : last === day ? "Ends today"
        : `Until ${new Date(`${last}T12:00:00`).toLocaleDateString(undefined, { weekday: "short" })}`;
      result.push({
        key: `bar-${bar.event.id}`,
        height: heightFor(bar.event),
        node: (
          <div style={color.vars} className="flex w-full min-w-0 items-center gap-4">
            <span className={`h-10 w-2 shrink-0 rounded-full ${color.dot}`} />
            <span className={`w-32 shrink-0 text-lg font-normal ${color.text}`}>{when}</span>
            {isWorkEvent(bar.event) && <WorkMark className="h-5 w-5" />}
            <span className={`${clamp(bar.event)} min-w-0 flex-1 break-words text-2xl leading-tight ${isWorkEvent(bar.event) ? WORK_TITLE : "font-normal"}`}>{bar.event.title}</span>
            <FitText className="max-w-[10rem] shrink-0 text-base font-medium text-muted-foreground" min={0.75}>{whoOrWhere(bar.event)}</FitText>
          </div>
        ),
      });
    }
    for (const event of week.timed[index]) {
      const color = colorOf(colors, event);
      const status = statusOf(event, now);
      result.push({
        key: event.id,
        height: heightFor(event),
        node: (
          <div style={color.vars} className={`flex w-full min-w-0 items-center gap-4 ${status === "past" ? "opacity-45" : ""}`}>
            <span className={`h-10 w-2 shrink-0 rounded-full ${color.dot}`} />
            <span className={`w-32 shrink-0 text-lg font-normal tabular-nums ${color.text}`}>{status === "now" ? "Now" : timeLabel(event.start)}</span>
            {isWorkEvent(event) && <WorkMark className="h-5 w-5" />}
            <span className={`${clamp(event)} min-w-0 flex-1 break-words text-2xl leading-tight ${isWorkEvent(event) ? WORK_TITLE : "font-normal"}`}>{event.title}</span>
            <FitText className="max-w-[10rem] shrink-0 text-base font-medium text-muted-foreground" min={0.75}>{whoOrWhere(event)}</FitText>
          </div>
        ),
      });
    }
    return result;
    // fontsReady: measured again in the real font once it has loaded.
  }, [week, index, colors, now, day, rowHeight, twoLineHeight, threeLineHeight, sheet?.width, tight, fontsReady]);

  const heading = day === today ? "Today"
    : new Date(`${day}T12:00:00`).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
  const list = rows.length === 0
    ? <p className="py-2 text-xl text-muted-foreground">Nothing on the calendar.</p>
    : <kit.PagedList rows={rows} resetKey={day} pager={tight ? "compact" : shape.compact ? (shape.wide ? "side" : "compact") : "below"} />;
  if (tight) {
    // Too short for a heading row: heading and Close on the left, a slim pager below the rows.
    return (
      <div ref={sheetRef} className="absolute inset-0 z-10 flex flex-row gap-4 rounded-[1.75rem] bg-white px-4 py-2 shadow-2xl dark:bg-neutral-950" role="dialog" aria-label={heading}>
        <div className="flex w-[8.5rem] shrink-0 flex-col justify-center gap-2">
          <h2 className="break-words text-xl font-medium leading-tight">{heading}</h2>
          <button type="button" onClick={onClose} className="flex h-12 items-center justify-center gap-2 rounded-2xl bg-muted/80 px-4 text-lg font-medium active:bg-muted" aria-label="Close">
            <X className="h-6 w-6" /> Close
          </button>
        </div>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">{list}</div>
      </div>
    );
  }
  return (
    <div ref={sheetRef} className="absolute inset-0 z-10 flex flex-col rounded-[1.75rem] bg-white px-6 pb-4 pt-3 shadow-2xl dark:bg-neutral-950" role="dialog" aria-label={heading}>
      <div className="flex h-14 shrink-0 items-center gap-3">
        <CalendarDays className="h-7 w-7 text-primary" />
        <h2 className="min-w-0 flex-1"><FitText className="text-2xl font-medium" min={0.75}>{heading}</FitText></h2>
        <button type="button" onClick={onClose} className="flex h-12 min-w-12 items-center justify-center gap-2 rounded-2xl bg-muted/80 px-4 text-lg font-medium active:bg-muted" aria-label="Close">
          <X className="h-6 w-6" /> Close
        </button>
      </div>
      {list}
    </div>
  );
}

// ---------------------------------------------------------------------------
// The tab
// ---------------------------------------------------------------------------

/** Today's reminders and leaving times, for the Calendar tab with no calendar connected. */
export interface CalendarTodayItems {
  reminders: Array<{ id: string; title: string; time: string; personName: string | null; personColor: string | null; doneToday: boolean }>;
  departures: Array<{ id: string; name: string; time: string }>;
}

const TODAY_ROW = 64;

function hhmmLabel(time: string): string {
  const [hour, minute] = time.split(":").map(Number);
  const at = new Date(2000, 0, 1, hour, minute);
  return shortTime(at);
}

/**
 * No calendar connected: instead of one big empty card (family survey, 2026-12-15), today's reminders and
 * leaving times by time, as many fixed rows as fit, and one quiet line about connecting a calendar.
 */
function CalendarEmpty({ items, glass, now }: { items: CalendarTodayItems | null; glass: string; now: Date }) {
  // The card is as tall as its rows, so what fits is counted from the space around it (the tab's height less
  // the card's own title, padding and footer), never from the list itself, which only grows to what it shows.
  const [room, roomSize] = useSize<HTMLDivElement>();
  const [card, cardSize] = useSize<HTMLElement>();
  const [ref, size] = useSize<HTMLUListElement>();
  const rows = [
    ...(items?.departures ?? []).map(departure => ({ key: `d:${departure.id}`, time: departure.time, title: departure.name, leave: true, who: null as string | null, color: null as string | null, done: false })),
    ...(items?.reminders ?? []).map(reminder => ({ key: `r:${reminder.id}`, time: reminder.time, title: reminder.title, leave: false, who: reminder.personName, color: reminder.personColor, done: reminder.doneToday })),
  ].sort((a, b) => a.time.localeCompare(b.time) || a.title.localeCompare(b.title));
  const fits = size && roomSize && cardSize ? Math.max(1, Math.floor((roomSize.height - (cardSize.height - size.height) - 2) / TODAY_ROW)) : rows.length;
  // More than fits: start from what's still to come (the first not done at or after now), earlier ones first to go.
  const nowTime = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  const slots = Math.max(1, fits - 1);
  const upcoming = rows.findIndex(row => row.time >= nowTime && !row.done);
  const start = rows.length <= fits ? 0 : Math.max(0, Math.min(upcoming < 0 ? rows.length : upcoming, rows.length - slots));
  const shown = rows.length <= fits ? rows : rows.slice(start, start + slots);
  const earlier = rows.length <= fits ? 0 : start;
  const later = rows.length - shown.length - earlier;
  const hidden = earlier + later;
  const moreLine = [earlier ? `${earlier} earlier` : "", later ? `${later} more later` : ""].filter(Boolean).join(" · ");
  return (
    // As tall as its rows, up to the whole tab, so a short day leaves the photo showing instead of empty glass.
    <div ref={room} className="flex h-full min-h-0 flex-col">
      <section ref={card} className={`flex max-h-full min-h-0 flex-col rounded-[1.75rem] px-6 py-4 ${glass}`}>
        <h2 className="flex shrink-0 items-center gap-3 text-xl font-semibold" style={{ height: 48 }}>
          <CalendarDays className="h-6 w-6 shrink-0 text-primary" aria-hidden="true" /> Today
        </h2>
        {/* Always there, so its height is measured from the start (useSize measures once it's mounted). */}
        <ul ref={ref} className="min-h-0 flex-1 overflow-hidden">
          {rows.length === 0 && <li className="py-2 text-xl text-muted-foreground">No reminders or leaving times today.</li>}
          {shown.map(row => (
            <li key={row.key} className={`flex items-center gap-4 border-b border-border/50 ${row.done ? "text-muted-foreground" : ""}`} style={{ height: TODAY_ROW }}>
              <span className="w-24 shrink-0 text-lg tabular-nums text-muted-foreground">{hhmmLabel(row.time)}</span>
              <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${row.leave ? "bg-sky-500/15 text-sky-700 dark:text-sky-300" : "bg-primary/12 text-primary"}`} aria-hidden="true">
                {row.leave ? <Bus className="h-5 w-5" /> : row.done ? <Check className="h-5 w-5" /> : <Bell className="h-5 w-5" />}
              </span>
              <span className={`line-clamp-2 min-w-0 flex-1 break-words text-xl leading-7 ${row.done ? "line-through" : ""}`}>{row.leave ? `Leave: ${row.title}` : row.title}</span>
              {row.who && (
                <span className="flex max-w-[30%] shrink-0 items-center gap-2 text-lg text-muted-foreground">
                  <span className="h-3 w-3 shrink-0 rounded-full" style={{ background: row.color ?? "currentColor" }} aria-hidden="true" />
                  <FitText min={0.75}>{row.who}</FitText>
                </span>
              )}
            </li>
            ))}
          {hidden > 0 && <li className="flex items-center text-lg text-muted-foreground" style={{ height: TODAY_ROW }}>+{moreLine}</li>}
        </ul>
        <p className="shrink-0 pt-2 text-base text-muted-foreground">No calendar is connected yet. A parent can add one in the HomeHub app.</p>
      </section>
    </div>
  );
}

export function CalendarTab({ calendar, today, now, shape, kit, focusDay = null, todayItems = null }: {
  calendar: KioskCalendar; today: string; now: Date; shape: Shape; kit: CalendarKit;
  /** Shown in place of the week when no calendar is connected. */
  todayItems?: CalendarTodayItems | null;
  /** Open on the page with this day (Home's "+N more"); otherwise the usual first page. */
  focusDay?: string | null;
}) {
  const [ref, size] = useSize<HTMLElement>();
  const [openDay, setOpenDay] = useState<string | null>(null);
  const thisMonday = mondayOf(today);
  // At the weekend, let it be the weekend: Saturday and Sunday open on just
  // those two days (Next shows next week). From 5 PM on Sunday the screen
  // opens on the coming week instead, with the weekend one tap Back.
  const weekend = today >= addDays(thisMonday, 5);
  const sundayEvening = today === addDays(thisMonday, 6) && now.getHours() >= 17;
  // Next week's page holds anything from next Monday on.
  const firstPage = focusDay ? (focusDay >= addDays(thisMonday, 7) ? 1 : 0) : sundayEvening ? 1 : 0;
  const [offset, setOffset] = useState(firstPage);
  useEffect(() => { setOffset(firstPage); setOpenDay(null); }, [today, firstPage]);

  const colors = useMemo(() => calendarColors(calendar), [calendar]);
  const weeks = useMemo(
    () => [
      weekend ? layoutDays(calendar.events, [addDays(thisMonday, 5), addDays(thisMonday, 6)]) : layoutWeek(calendar.events, thisMonday),
      layoutWeek(calendar.events, addDays(thisMonday, 7)),
    ],
    [calendar.events, thisMonday, weekend],
  );
  const week = weeks[offset];
  const pending = calendar.pending ?? [];
  const nothingYet = pending.length > 0 && calendar.events.length === 0;

  if (!calendar.configured) {
    return <CalendarEmpty items={todayItems} glass={kit.GLASS} now={now} />;
  }

  const go = (next: number) => { setOffset(next); setOpenDay(null); };
  const navButton = "flex h-12 shrink-0 items-center justify-center gap-1 rounded-2xl px-4 text-lg font-medium disabled:opacity-35";
  // A window too short for a heading row plus a day's first event (a laptop
  // browser with its toolbars): the heading and buttons move to a rail on the left.
  const tight = shape.wide && size !== null && size.height < 320;
  // A narrow portrait screen: arrows only, so the calendar names keep their room.
  const narrow = !shape.wide && size !== null && size.width < 700;
  const iconOnly = shape.compact || tight || narrow;
  const label = offset === 0 ? (weekend ? "This weekend" : "This week") : "Next week";
  const legend = legendEntries(colors, [...week.bars.map(bar => bar.event), ...week.timed.flat()]);
  const buttons = (
    <div className="flex shrink-0 gap-2">
      <button type="button" disabled={offset === 0} onClick={() => go(0)} className={`${navButton} bg-muted/70 active:bg-muted`} aria-label={weekend ? "This weekend" : "This week"}>
        <ChevronLeft className="h-6 w-6" />{!iconOnly && <span>Back</span>}
      </button>
      <button type="button" disabled={offset === 1} onClick={() => go(1)} className={`${navButton} bg-primary text-primary-foreground active:bg-primary/90`} aria-label="Next week">
        {!iconOnly && <span>Next</span>}<ChevronRight className="h-6 w-6" />
      </button>
    </div>
  );
  const failed = calendar.failedCalendars.length > 0
    ? `Couldn't load: ${calendar.failedCalendars.join(", ")}${calendar.needsParent ? ". A parent can check it in HomeHub." : ""}`
    : null;
  const stillLoading = pending.length > 0 && !nothingYet ? `Still loading ${pending.join(", ")}…` : null;

  const body = nothingYet ? (
    <div className={`flex min-h-0 min-w-0 flex-1 items-center justify-center text-center ${tight ? "flex-row gap-3" : "flex-col gap-3"}`} role="status">
      <Loader2 className={`${tight ? "h-8 w-8" : "h-12 w-12"} shrink-0 animate-spin text-primary`} />
      <p className={`${tight ? "text-2xl" : "text-3xl"} font-medium`}>Loading calendar…</p>
      {!tight && <p className="max-w-xl text-xl text-muted-foreground">Getting {pending.join(" and ")}. This takes a few seconds after HomeHub updates.</p>}
    </div>
  ) : shape.wide ? (
    <WideWeek week={week} colors={colors} now={now} today={today} shape={shape} tight={tight} loading={pending.length > 0} onOpen={setOpenDay} />
  ) : (
    <Agenda weeks={weeks} colors={colors} now={now} today={today} shape={shape} loading={pending.length > 0} kit={kit} onOpen={setOpenDay} />
  );

  return (
    <section ref={ref} className={`relative flex h-full rounded-[1.75rem] ${tight ? "flex-row gap-3 px-3 py-2" : `flex-col ${shape.compact ? "px-2.5 pb-1.5 pt-1" : "px-3 pb-2 pt-1"}`} ${kit.GLASS}`}>
      {tight ? (
        <div className="flex w-[6.5rem] shrink-0 flex-col justify-center gap-0.5">
          <h2 className="break-words text-lg font-medium leading-tight">{label}</h2>
          {(failed || stillLoading) && (
            <p className={`flex items-center gap-1 text-sm font-medium ${failed ? "text-amber-700 dark:text-amber-300" : "text-sky-700 dark:text-sky-300"}`}>
              {!failed && <Loader2 className="h-4 w-4 shrink-0 animate-spin" />}
              <span className="min-w-0 break-words">{failed ?? stillLoading}</span>
            </p>
          )}
          <div className="mt-1">{buttons}</div>
        </div>
      ) : (
        <>
          {narrow && legend ? (
            // Too narrow for a heading and every name: the names are the heading (the list says "Today").
            <div className="flex min-h-12 shrink-0 items-center py-1.5">
              <Legend entries={legend} wrap />
            </div>
          ) : (
            <div className={`flex shrink-0 items-center gap-3 pl-1 ${shape.compact ? "h-12" : "h-[3.25rem]"}`}>
              <h2 className="flex min-w-0 shrink-0 items-baseline gap-3">
                <span className="text-xl font-medium">{shape.wide ? label : "Coming up"}</span>
              </h2>
              {legend && <Legend entries={legend} />}
              {/* Portrait lists both weeks and pages with its own Back/Next. */}
              {shape.wide && <div className="ml-auto">{buttons}</div>}
            </div>
          )}
          {failed && (
            <p className="mb-2 shrink-0 break-words rounded-2xl bg-amber-100 px-4 py-2 text-lg font-medium text-amber-900 dark:bg-amber-500/20 dark:text-amber-200">{failed}</p>
          )}
          {stillLoading && (
            <p className="mb-2 flex shrink-0 items-center gap-2 rounded-2xl bg-sky-100 px-4 py-2 text-lg font-medium text-sky-900 dark:bg-sky-500/20 dark:text-sky-100">
              <Loader2 className="h-5 w-5 shrink-0 animate-spin" /> {stillLoading}
            </p>
          )}
        </>
      )}
      {body}
      {openDay && <DaySheet day={openDay} week={weeks.find(w => w.days.includes(openDay)) ?? week} colors={colors} now={now} today={today} shape={shape} tight={tight} kit={kit} onClose={() => setOpenDay(null)} />}
    </section>
  );
}
