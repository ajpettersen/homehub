import { useCallback, useEffect, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { PeopleDots, colorOf, type CalendarColor, type EventPerson, type KioskCalendar } from "@/components/kiosk/KioskCalendar";
import { personColor } from "@/lib/personColors";
import type { WhoChoices } from "@/lib/calendarWho";
import { TAPPABLE, eventTapProps, useOpenEvent } from "./EventDetails";
import { barsOn, dayNumber, statusOf, timeLabel, weekdayLong, weekdayShort, type Bar, type CalendarEvent, type Week } from "./week";

// The signed-in app's week (the Calendar page and Home): the household's
// calendars from /api/app/calendar, each event in its main person's colour
// (or the Family colour, or its calendar's when it's nobody's in particular),
// like the wall screen. A week grid from tablet width up; one card per day
// on phones, where seven columns can't be read.

const REFRESH_MS = 5 * 60_000;

export function useNow(intervalMs: number): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

/** The app's calendar: the wall screen's, plus `who` (people to pick) for a household admin. */
export type AppCalendar = Omit<KioskCalendar, "events"> & { events: CalendarEvent[]; who?: WhoChoices };

/** `range` "months": this month and the next two, for Calendar → Month (no new AI sorting on the server). */
export function useAppCalendar(enabled = true, range: "week" | "months" = "week") {
  const [calendar, setCalendar] = useState<AppCalendar | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    try {
      const response = await fetch(range === "months" ? "/api/app/calendar?range=months" : "/api/app/calendar", { cache: "no-store" });
      if (!response.ok) throw new Error(String(response.status));
      setCalendar(await response.json() as AppCalendar);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [range]);
  useEffect(() => {
    if (!enabled) return;
    void load();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [load, enabled]);
  // Calendars still downloading after a server restart: look again shortly.
  useEffect(() => {
    if (!enabled || !calendar?.pending?.length) return;
    const timer = window.setTimeout(() => void load(), 5_000);
    return () => window.clearTimeout(timer);
  }, [calendar, load, enabled]);
  return { calendar, failed, retry: load };
}

function whoFor(event: CalendarEvent): string {
  return event.people && event.people.length > 0 ? event.people.map(person => person.name).join(", ") : event.calendar;
}

export function BarPill({ bar, colors, className = "" }: { bar: Pick<Bar, "event" | "openStart" | "openEnd">; colors: Map<string, CalendarColor>; className?: string }) {
  const color = colorOf(colors, bar.event);
  const rounding = `${bar.openStart ? "rounded-l-sm" : "rounded-l-lg"} ${bar.openEnd ? "rounded-r-sm" : "rounded-r-lg"}`;
  const open = useOpenEvent();
  return (
    <span style={color.vars} title={`${bar.event.title} (${whoFor(bar.event)})`} {...eventTapProps(open, bar.event)} className={`flex min-w-0 items-center gap-1 px-2 text-xs font-medium ${color.bar} ${rounding} ${open ? TAPPABLE : ""} ${className}`}>
      {bar.openStart && <ChevronLeft className="-ml-1 h-3.5 w-3.5 shrink-0 opacity-80" />}
      <span className="min-w-0 flex-1 truncate">{bar.event.title}</span>
      <PeopleDots event={bar.event} className="h-2 w-2" />
      {bar.openEnd && <ChevronRight className="-mr-1 h-3.5 w-3.5 shrink-0 opacity-80" />}
    </span>
  );
}

function EventCard({ event, colors, now, dayPast }: { event: CalendarEvent; colors: Map<string, CalendarColor>; now: Date; dayPast: boolean }) {
  const color = colorOf(colors, event);
  const status = statusOf(event, now);
  const highlight = status === "now" || status === "soon";
  const open = useOpenEvent();
  return (
    <li
      style={color.vars}
      title={`${timeLabel(event.start)} · ${event.title} (${whoFor(event)})`}
      {...eventTapProps(open, event)}
      className={`rounded-lg border-l-4 py-1.5 pl-2 pr-1.5 ${open ? TAPPABLE : ""} ${color.edge} ${color.soft} ${status === "past" && !dayPast ? "opacity-50" : ""} ${highlight ? `ring-2 ${color.ring}` : ""}`}
    >
      <p className="flex items-center gap-1.5">
        <span className={`min-w-0 flex-1 truncate text-xs font-normal tabular-nums ${color.text}`}>
          {status === "now" ? "Now" : status === "soon" ? `Soon · ${timeLabel(event.start)}` : timeLabel(event.start)}
        </span>
        <PeopleDots event={event} className="h-2 w-2" />
      </p>
      <p className="line-clamp-2 text-sm leading-snug text-foreground">{event.title}</p>
    </li>
  );
}

export function EventRow({ event, colors, now, dayPast }: { event: CalendarEvent; colors: Map<string, CalendarColor>; now: Date; dayPast: boolean }) {
  const color = colorOf(colors, event);
  const status = statusOf(event, now);
  const highlight = status === "now" || status === "soon";
  const open = useOpenEvent();
  return (
    <li style={color.vars} {...eventTapProps(open, event)} className={`flex min-h-11 items-center gap-3 rounded-lg px-2 py-1.5 ${open ? TAPPABLE : ""} ${status === "past" && !dayPast ? "opacity-50" : ""} ${highlight ? `${color.soft} ring-2 ${color.ring}` : ""}`}>
      <span className={`h-6 w-1.5 shrink-0 rounded-full ${color.dot}`} aria-hidden="true" />
      <span className={`w-[4.75rem] shrink-0 text-sm font-normal tabular-nums ${color.text}`}>{status === "now" ? "Now" : timeLabel(event.start)}</span>
      <span className="min-w-0 flex-1 text-sm leading-snug text-foreground">{event.title}</span>
      <PeopleDots event={event} className="h-2.5 w-2.5" />
    </li>
  );
}

/** Who and what the colours mean this week: people (and Family) first, then calendars whose events are nobody's in particular. */
export function WeekLegend({ week, colors }: { week: Week; colors: Map<string, CalendarColor> }) {
  const people = new Map<string, EventPerson>();
  const calendars = new Set<string>();
  for (const event of [...week.bars.map(bar => bar.event), ...week.timed.flat()]) {
    if (event.people && event.people.length > 0) for (const person of event.people) people.set(person.id, person);
    else calendars.add(event.calendar);
  }
  const shownCalendars = [...colors].filter(([name]) => calendars.has(name));
  if (people.size + shownCalendars.length < 2) return null;
  return (
    <ul className="flex flex-wrap items-center gap-x-4 gap-y-1.5" aria-label="Colours">
      {[...people.values()].map(person => (
        <li key={`p-${person.id}`} className="flex min-w-0 items-center gap-1.5 text-xs font-normal text-muted-foreground">
          <span className="h-2.5 w-2.5 shrink-0 rounded-full shadow-[0_0_0_1px_rgba(0,0,0,0.2)]" style={{ backgroundColor: personColor(person.color) }} />
          <span className="max-w-[12rem] truncate">{person.name}</span>
        </li>
      ))}
      {shownCalendars.map(([name, color]) => (
        <li key={`c-${name}`} className="flex min-w-0 items-center gap-1.5 text-xs font-normal text-muted-foreground">
          <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${color.dot}`} />
          <span className="max-w-[12rem] truncate">{name}</span>
        </li>
      ))}
    </ul>
  );
}

/** Seven columns, multi-day bars across the top. `maxPerDay` (Home) shows that many per day and "+N more". */
export function WeekGrid({ week, colors, now, today, maxPerDay, minHeight = "16rem" }: {
  week: Week; colors: Map<string, CalendarColor>; now: Date; today: string; maxPerDay?: number; minHeight?: string;
}) {
  return (
    <div className="overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
      <div className="grid grid-cols-7 border-b border-border">
        {week.days.map(day => {
          const isToday = day === today;
          return (
            <div key={day} className={`flex min-w-0 items-baseline gap-1.5 border-r border-border px-2 py-2 last:border-r-0 lg:px-3 ${isToday ? "bg-primary/10" : ""}`}>
              <span className={`truncate text-xs font-medium uppercase tracking-wide ${isToday ? "text-primary" : "text-muted-foreground"}`}>{weekdayShort(day)}</span>
              <span className={`text-lg font-medium ${isToday ? "text-primary" : day < today ? "text-muted-foreground" : "text-foreground"}`}>{dayNumber(day)}</span>
              {isToday && <span className="ml-auto hidden text-[11px] font-medium text-primary lg:inline">Today</span>}
            </div>
          );
        })}
      </div>
      {week.lanes > 0 && (
        <div className="grid grid-cols-7 gap-y-1 border-b border-border px-1 py-1.5" style={{ gridTemplateRows: `repeat(${week.lanes}, 1.625rem)` }}>
          {week.bars.map(bar => (
            <div key={`${bar.event.id}:${bar.from}`} className="min-w-0 px-0.5" style={{ gridColumn: `${bar.from + 1} / ${bar.to + 2}`, gridRow: bar.lane + 1 }}>
              <BarPill bar={bar} colors={colors} className="h-full" />
            </div>
          ))}
        </div>
      )}
      <div className="grid grid-cols-7" style={{ minHeight }}>
        {week.days.map((day, index) => {
          const all = week.timed[index];
          const events = maxPerDay !== undefined && all.length > maxPerDay ? all.slice(0, maxPerDay - 1) : all;
          const hidden = all.length - events.length;
          const isToday = day === today;
          const dayPast = day < today;
          return (
            <div key={day} className={`min-w-0 border-r border-border p-1.5 last:border-r-0 ${isToday ? "bg-primary/[0.04]" : ""} ${dayPast ? "bg-muted/30" : ""}`}>
              {all.length > 0 ? (
                <ul className={`space-y-1.5 ${dayPast ? "opacity-60" : ""}`}>
                  {events.map(event => <EventCard key={event.id} event={event} colors={colors} now={now} dayPast={dayPast} />)}
                  {hidden > 0 && <li className="px-1.5 text-xs font-medium text-primary">+{hidden} more</li>}
                </ul>
              ) : (
                <p className="px-1.5 pt-1 text-xs text-muted-foreground/70">{barsOn(week, index).length > 0 ? "" : "Nothing planned"}</p>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Phones: one card per day. `fromToday` (Home) skips days already over. */
export function DayList({ week, colors, now, today, fromToday = false, todayOnly = false }: { week: Week; colors: Map<string, CalendarColor>; now: Date; today: string; fromToday?: boolean; todayOnly?: boolean }) {
  return (
    <ol className={`grid gap-3 ${todayOnly ? "" : "lg:grid-cols-2"}`}>
      {week.days.map((day, index) => {
        if (fromToday && day < today) return null;
        if (todayOnly && day !== today) return null;
        const isToday = day === today;
        const dayPast = day < today;
        const bars = barsOn(week, index);
        const events = week.timed[index];
        const empty = bars.length === 0 && events.length === 0;
        return (
          <li key={day} className={`rounded-2xl border bg-card p-3 shadow-sm ${isToday ? "border-primary/40 ring-1 ring-primary/30" : "border-border"} ${dayPast ? "opacity-70" : ""}`}>
            <div className="mb-1.5 flex items-center gap-2 px-1">
              <h3 className={`text-sm font-medium ${isToday ? "text-primary" : "text-foreground"}`}>{weekdayLong(day)}</h3>
              {isToday && <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary">Today</span>}
            </div>
            {bars.length > 0 && (
              <div className="mb-1.5 space-y-1 px-1">
                {bars.map(bar => (
                  <BarPill key={`${bar.event.id}:${bar.from}`} bar={{ event: bar.event, openStart: bar.from < index, openEnd: bar.to > index }} colors={colors} className="h-7" />
                ))}
              </div>
            )}
            {events.length > 0 && (
              <ul className="space-y-0.5">
                {events.map(event => <EventRow key={event.id} event={event} colors={colors} now={now} dayPast={dayPast} />)}
              </ul>
            )}
            {empty && <p className="px-1 pb-1 text-sm text-muted-foreground">Nothing planned</p>}
          </li>
        );
      })}
    </ol>
  );
}
