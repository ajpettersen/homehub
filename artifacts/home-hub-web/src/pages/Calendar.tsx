import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "wouter";
import { AlertTriangle, CalendarDays, ChevronLeft, ChevronRight, Loader2, Settings as SettingsIcon } from "lucide-react";
import { useGetMe, getGetMeQueryKey } from "@workspace/api-client-react";
import { calendarColors, colorOf, type CalendarColor, type KioskCalendar } from "@/components/kiosk/KioskCalendar";
import {
  addDays, barsOn, dayNumber, layoutWeek, mondayOf, rangeLabel, statusOf, timeLabel, weekdayLong, weekdayShort,
  type Bar, type CalendarEvent, type Week,
} from "@/components/calendar/week";
import { getLocalDateOnly } from "@/lib/dateOnly";

// The app's Calendar: the household's calendars as a week, like the wall
// screen's Calendar tab (same server code via /api/app/calendar, same colours
// per calendar, this week and next). Unlike the wall screen, it may scroll.

const REFRESH_MS = 5 * 60_000;
const SETTINGS_HREF = "/settings?section=calendar-weather";

function useNow(intervalMs: number): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), intervalMs);
    return () => window.clearInterval(timer);
  }, [intervalMs]);
  return now;
}

function useCalendar() {
  const [calendar, setCalendar] = useState<KioskCalendar | null>(null);
  const [failed, setFailed] = useState(false);
  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/app/calendar", { cache: "no-store" });
      if (!response.ok) throw new Error(String(response.status));
      setCalendar(await response.json() as KioskCalendar);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);
  useEffect(() => {
    void load();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [load]);
  // Calendars still downloading after a server restart: look again shortly.
  useEffect(() => {
    if (!calendar?.pending?.length) return;
    const timer = window.setTimeout(() => void load(), 5_000);
    return () => window.clearTimeout(timer);
  }, [calendar, load]);
  return { calendar, failed, retry: load };
}

function BarPill({ bar, colors, className = "" }: { bar: Pick<Bar, "event" | "openStart" | "openEnd">; colors: Map<string, CalendarColor>; className?: string }) {
  const color = colorOf(colors, bar.event.calendar);
  const rounding = `${bar.openStart ? "rounded-l-sm" : "rounded-l-lg"} ${bar.openEnd ? "rounded-r-sm" : "rounded-r-lg"}`;
  return (
    <span title={bar.event.title} className={`flex min-w-0 items-center gap-1 px-2 text-xs font-semibold ${color.bar} ${rounding} ${className}`}>
      {bar.openStart && <ChevronLeft className="-ml-1 h-3.5 w-3.5 shrink-0 opacity-80" />}
      <span className="min-w-0 flex-1 truncate">{bar.event.title}</span>
      {bar.openEnd && <ChevronRight className="-mr-1 h-3.5 w-3.5 shrink-0 opacity-80" />}
    </span>
  );
}

function EventCard({ event, colors, now, dayPast }: { event: CalendarEvent; colors: Map<string, CalendarColor>; now: Date; dayPast: boolean }) {
  const color = colorOf(colors, event.calendar);
  const status = statusOf(event, now);
  const highlight = status === "now" || status === "soon";
  return (
    <li
      title={`${timeLabel(event.start)} · ${event.title} (${event.calendar})`}
      className={`rounded-lg border-l-4 py-1.5 pl-2 pr-1.5 ${color.edge} ${color.soft} ${status === "past" && !dayPast ? "opacity-50" : ""} ${highlight ? `ring-2 ${color.ring}` : ""}`}
    >
      <p className={`text-xs font-bold tabular-nums ${color.text}`}>
        {status === "now" ? "Now" : status === "soon" ? `Soon · ${timeLabel(event.start)}` : timeLabel(event.start)}
      </p>
      <p className="line-clamp-2 text-sm font-semibold leading-snug text-foreground">{event.title}</p>
    </li>
  );
}

function EventRow({ event, colors, now, dayPast }: { event: CalendarEvent; colors: Map<string, CalendarColor>; now: Date; dayPast: boolean }) {
  const color = colorOf(colors, event.calendar);
  const status = statusOf(event, now);
  const highlight = status === "now" || status === "soon";
  return (
    <li className={`flex min-h-11 items-center gap-3 rounded-lg px-2 py-1.5 ${status === "past" && !dayPast ? "opacity-50" : ""} ${highlight ? `${color.soft} ring-2 ${color.ring}` : ""}`}>
      <span className={`h-6 w-1.5 shrink-0 rounded-full ${color.dot}`} aria-hidden="true" />
      <span className={`w-[4.75rem] shrink-0 text-sm font-bold tabular-nums ${color.text}`}>{status === "now" ? "Now" : timeLabel(event.start)}</span>
      <span className="min-w-0 flex-1 text-sm font-medium leading-snug text-foreground">{event.title}</span>
    </li>
  );
}

function Legend({ colors }: { colors: Map<string, CalendarColor> }) {
  if (colors.size < 2) return null;
  return (
    <ul className="flex flex-wrap items-center gap-x-4 gap-y-1.5" aria-label="Calendars">
      {[...colors].map(([name, color]) => (
        <li key={name} className="flex min-w-0 items-center gap-1.5 text-xs font-semibold text-muted-foreground">
          <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${color.dot}`} />
          <span className="max-w-[12rem] truncate">{name}</span>
        </li>
      ))}
    </ul>
  );
}

/** Desktop: seven columns, multi-day bars across the top. */
function WeekGrid({ week, colors, now, today }: { week: Week; colors: Map<string, CalendarColor>; now: Date; today: string }) {
  return (
    <div className="overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
      <div className="grid grid-cols-7 border-b border-border">
        {week.days.map(day => {
          const isToday = day === today;
          return (
            <div key={day} className={`flex items-baseline gap-1.5 border-r border-border px-3 py-2 last:border-r-0 ${isToday ? "bg-primary/10" : ""}`}>
              <span className={`text-xs font-bold uppercase tracking-wide ${isToday ? "text-primary" : "text-muted-foreground"}`}>{weekdayShort(day)}</span>
              <span className={`text-lg font-bold ${isToday ? "text-primary" : day < today ? "text-muted-foreground" : "text-foreground"}`}>{dayNumber(day)}</span>
              {isToday && <span className="ml-auto text-[11px] font-bold text-primary">Today</span>}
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
      <div className="grid min-h-[16rem] grid-cols-7">
        {week.days.map((day, index) => {
          const events = week.timed[index];
          const isToday = day === today;
          const dayPast = day < today;
          return (
            <div key={day} className={`min-w-0 border-r border-border p-1.5 last:border-r-0 ${isToday ? "bg-primary/[0.04]" : ""} ${dayPast ? "bg-muted/30" : ""}`}>
              {events.length > 0 ? (
                <ul className={`space-y-1.5 ${dayPast ? "opacity-60" : ""}`}>
                  {events.map(event => <EventCard key={event.id} event={event} colors={colors} now={now} dayPast={dayPast} />)}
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

/** Phones and tablets: one card per day. */
function DayList({ week, colors, now, today }: { week: Week; colors: Map<string, CalendarColor>; now: Date; today: string }) {
  return (
    <ol className="grid gap-3 lg:grid-cols-2">
      {week.days.map((day, index) => {
        const isToday = day === today;
        const dayPast = day < today;
        const bars = barsOn(week, index);
        const events = week.timed[index];
        const empty = bars.length === 0 && events.length === 0;
        return (
          <li key={day} className={`rounded-2xl border bg-card p-3 shadow-sm ${isToday ? "border-primary/40 ring-1 ring-primary/30" : "border-border"} ${dayPast ? "opacity-70" : ""}`}>
            <div className="mb-1.5 flex items-center gap-2 px-1">
              <h3 className={`text-sm font-bold ${isToday ? "text-primary" : "text-foreground"}`}>{weekdayLong(day)}</h3>
              {isToday && <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-bold text-primary">Today</span>}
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

export default function CalendarPage() {
  const { data: me } = useGetMe({ query: { queryKey: getGetMeQueryKey() } });
  const canSetUp = me?.role === "family" && !!me.isAdmin;
  const { calendar, failed, retry } = useCalendar();
  const now = useNow(60_000);
  const today = getLocalDateOnly(now);
  const [offset, setOffset] = useState(0);

  const colors = useMemo(() => (calendar ? calendarColors(calendar) : new Map<string, CalendarColor>()), [calendar]);
  const monday = addDays(mondayOf(today), offset * 7);
  const week = useMemo(() => layoutWeek(calendar?.events ?? [], monday), [calendar, monday]);
  const pending = calendar?.pending ?? [];
  const nothingYet = pending.length > 0 && (calendar?.events.length ?? 0) === 0;

  const settingsLink = canSetUp && (
    <Link
      href={SETTINGS_HREF}
      className="inline-flex min-h-10 items-center gap-2 rounded-xl border border-border bg-card px-3 text-sm font-semibold text-muted-foreground shadow-sm transition-colors hover:border-primary/30 hover:text-primary"
    >
      <SettingsIcon className="h-4 w-4" /> Calendar settings
    </Link>
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="flex items-center gap-3 font-serif text-3xl font-bold text-foreground sm:text-4xl">
            <CalendarDays className="h-8 w-8 text-primary" /> Calendar
          </h1>
          <p className="mt-2 text-lg text-muted-foreground">The family's calendars, this week and next.</p>
        </div>
        {calendar?.configured && settingsLink}
      </div>

      {calendar === null && !failed && (
        <div className="flex items-center justify-center gap-2 py-16 text-muted-foreground" role="status">
          <Loader2 className="h-5 w-5 animate-spin" /> Loading calendar…
        </div>
      )}

      {calendar === null && failed && (
        <div className="rounded-2xl border border-dashed border-border bg-card p-8 text-center">
          <p className="font-semibold text-foreground">Couldn't load the calendar.</p>
          <button type="button" onClick={() => void retry()} className="mt-3 rounded-xl bg-primary px-4 py-2 text-sm font-bold text-primary-foreground hover:bg-primary/90">Try again</button>
        </div>
      )}

      {calendar && !calendar.configured && (
        <div className="rounded-2xl border border-dashed border-border bg-card px-6 py-12 text-center">
          <CalendarDays className="mx-auto mb-3 h-10 w-10 text-muted-foreground/50" />
          <p className="font-serif text-xl font-bold text-foreground">No calendar connected yet</p>
          <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">
            {canSetUp
              ? "Add the family's calendars in Settings and they'll show here and on the wall screen."
              : "A household admin can add the family's calendars in Settings."}
          </p>
          {canSetUp && <div className="mt-4">{settingsLink}</div>}
        </div>
      )}

      {calendar?.configured && (
        <>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
            <h2 className="flex items-baseline gap-2">
              <span className="text-xl font-bold text-foreground">{offset === 0 ? "This week" : "Next week"}</span>
              <span className="text-base font-semibold text-muted-foreground">{rangeLabel(week.days)}</span>
            </h2>
            <div className="order-last w-full sm:order-none sm:w-auto sm:flex-1"><Legend colors={colors} /></div>
            <div className="ml-auto flex gap-2 sm:ml-0">
              <button type="button" disabled={offset === 0} onClick={() => setOffset(0)} aria-label="This week"
                className="flex min-h-10 items-center gap-1 rounded-xl border border-border bg-card px-3 text-sm font-bold text-foreground shadow-sm hover:bg-muted disabled:opacity-40">
                <ChevronLeft className="h-4 w-4" /> This week
              </button>
              <button type="button" disabled={offset === 1} onClick={() => setOffset(1)} aria-label="Next week"
                className="flex min-h-10 items-center gap-1 rounded-xl bg-primary px-3 text-sm font-bold text-primary-foreground shadow-sm hover:bg-primary/90 disabled:opacity-40">
                Next week <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          </div>

          {calendar.failedCalendars.length > 0 && (
            <p className="flex items-center gap-2 rounded-xl bg-amber-100 px-4 py-2 text-sm font-semibold text-amber-900 dark:bg-amber-500/20 dark:text-amber-200">
              <AlertTriangle className="h-4 w-4 shrink-0" /> Couldn't load: {calendar.failedCalendars.join(", ")}
            </p>
          )}
          {pending.length > 0 && !nothingYet && (
            <p className="flex items-center gap-2 rounded-xl bg-sky-100 px-4 py-2 text-sm font-semibold text-sky-900 dark:bg-sky-500/20 dark:text-sky-100">
              <Loader2 className="h-4 w-4 shrink-0 animate-spin" /> Still loading {pending.join(", ")}…
            </p>
          )}

          {nothingYet ? (
            <div className="flex flex-col items-center gap-2 py-16 text-center" role="status">
              <Loader2 className="h-8 w-8 animate-spin text-primary" />
              <p className="font-bold text-foreground">Loading calendar…</p>
              <p className="text-sm text-muted-foreground">Getting {pending.join(" and ")}. This takes a few seconds after HomeHub updates.</p>
            </div>
          ) : (
            <>
              <div className="hidden xl:block"><WeekGrid week={week} colors={colors} now={now} today={today} /></div>
              <div className="xl:hidden"><DayList week={week} colors={colors} now={now} today={today} /></div>
            </>
          )}
        </>
      )}
    </div>
  );
}
