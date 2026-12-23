import { useMemo, useState } from "react";
import { Bone, PageSkeleton } from "@/components/brand/PageSkeleton";
import { Link, useLocation, useSearch } from "wouter";
import { AlertTriangle, CalendarDays, ChevronLeft, ChevronRight, Loader2, Settings as SettingsIcon } from "lucide-react";
import { useGetMe, getGetMeQueryKey } from "@workspace/api-client-react";
import { calendarColors, type CalendarColor } from "@/components/kiosk/KioskCalendar";
import { ROLLING_WEEKS, layoutWeek, rangeLabel, rollingWeekStart } from "@/components/calendar/week";
import { DayList, WeekGrid, WeekLegend, useAppCalendar, useNow } from "@/components/calendar/AppWeek";
import { MonthGrid } from "@/components/calendar/AppMonth";
import { EventDetailsProvider } from "@/components/calendar/EventDetails";
import { addMonths, monthLabel, monthOf } from "@/components/calendar/month";
import { getLocalDateOnly } from "@/lib/dateOnly";
import { settingsLink } from "@/lib/settingsLinks";
import { TabSection } from "@/components/settings/TabSection";

// The app's Calendar: the household's calendars as a week grid, like the wall
// screen's Calendar tab (same server code via /api/app/calendar, same people
// and Family colours). Unlike the wall screen, the week starts at today: days
// already over fall off (the owner's ask, 2026-12-17), and a second page shows
// the seven days after. `today` comes from a clock that ticks every minute, so
// a page left open rolls over at local midnight. Unlike the wall screen, it may
// scroll. Phones get one card per day (components/calendar/AppWeek.tsx).
// Month (?view=month) is a plain grid of this month and the next two
// (components/calendar/AppMonth.tsx); the server reads that longer window
// apart from the wall screen's and never asks the AI about it.

/** How far ahead Month goes: this month and the next two, as far as the server reads. */
const MONTHS_AHEAD = 2;

const SETTINGS_HREF = settingsLink("calendar", "calendars");

export default function CalendarPage() {
  const { data: me } = useGetMe({ query: { queryKey: getGetMeQueryKey() } });
  const canSetUp = me?.role === "family" && !!me.isAdmin;
  const search = useSearch();
  const [, navigate] = useLocation();
  const view: "week" | "month" = new URLSearchParams(search).get("view") === "month" ? "month" : "week";
  const { calendar, failed, retry } = useAppCalendar(true, view === "month" ? "months" : "week");
  const now = useNow(60_000);
  const today = getLocalDateOnly(now);
  const [offset, setOffset] = useState(0);
  const [monthOffset, setMonthOffset] = useState(0);
  const [pickedDay, setPickedDay] = useState<string | null>(null);
  const month = addMonths(monthOf(today), monthOffset);
  const setView = (next: "week" | "month") => navigate(next === "month" ? "/calendar?view=month" : "/calendar", { replace: true });

  const colors = useMemo(() => (calendar ? calendarColors(calendar) : new Map<string, CalendarColor>()), [calendar]);
  const firstDay = rollingWeekStart(today, offset);
  const week = useMemo(() => layoutWeek(calendar?.events ?? [], firstDay), [calendar, firstDay]);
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
    <EventDetailsProvider calendar={calendar} reload={retry}>
    <div className="space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="flex items-center gap-3 font-serif text-3xl font-bold text-foreground sm:text-4xl">
            <CalendarDays className="h-8 w-8 text-primary" /> Calendar
          </h1>
          <p className="mt-2 text-lg text-muted-foreground">{view === "month" ? "The family's calendars, by month." : "The family's calendars, today and the next two weeks."}</p>
        </div>
        {calendar?.configured && settingsLink}
      </div>

      {calendar === null && !failed && (
        <CalendarBones />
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
        <div role="tablist" aria-label="Calendar view" className="inline-grid grid-cols-2 gap-1 rounded-2xl bg-muted/60 p-1">
          {(["week", "month"] as const).map(option => (
            <button key={option} type="button" role="tab" aria-selected={view === option} onClick={() => setView(option)}
              className={`min-h-10 rounded-xl px-4 text-sm font-bold transition-colors ${view === option ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"}`}>
              {option === "week" ? "Week" : "Month"}
            </button>
          ))}
        </div>
      )}

      {calendar?.configured && view === "month" && (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-xl font-bold text-foreground">{monthLabel(month)}</h2>
            <div className="ml-auto flex gap-2">
              <button type="button" disabled={monthOffset === 0} onClick={() => { setMonthOffset(value => value - 1); setPickedDay(null); }}
                className="flex min-h-10 items-center gap-1 rounded-xl border border-border bg-card px-3 text-sm font-bold text-foreground shadow-sm hover:bg-muted disabled:opacity-40">
                <ChevronLeft className="h-4 w-4" /> {monthLabel(addMonths(month, -1)).split(" ")[0]}
              </button>
              <button type="button" disabled={monthOffset === MONTHS_AHEAD} onClick={() => { setMonthOffset(value => value + 1); setPickedDay(null); }}
                className="flex min-h-10 items-center gap-1 rounded-xl bg-primary px-3 text-sm font-bold text-primary-foreground shadow-sm hover:bg-primary/90 disabled:opacity-40">
                {monthLabel(addMonths(month, 1)).split(" ")[0]} <ChevronRight className="h-4 w-4" />
              </button>
            </div>
          </div>
          {calendar.failedCalendars.length > 0 && (
            <p className="flex items-center gap-2 rounded-xl bg-amber-100 px-4 py-2 text-sm font-semibold text-amber-900 dark:bg-amber-500/20 dark:text-amber-200">
              <AlertTriangle className="h-4 w-4 shrink-0" /> Couldn't load: {calendar.failedCalendars.join(", ")}
            </p>
          )}
          {nothingYet ? (
            <div className="space-y-3">
              <p className="text-sm text-muted-foreground" role="status">Getting {pending.join(" and ")}. This takes a few seconds after HomeHub updates.</p>
              <CalendarBones />
            </div>
          ) : (
            <MonthGrid month={month} events={calendar.events} colors={colors} now={now} today={today}
              selected={pickedDay ?? (monthOffset === 0 ? today : null)} onSelect={setPickedDay} />
          )}
        </>
      )}

      {calendar?.configured && view === "week" && (
        <>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
            <h2 className="flex items-baseline gap-2">
              <span className="text-xl font-bold text-foreground">{offset === 0 ? "Coming up" : "The week after"}</span>
              <span className="text-base font-semibold text-muted-foreground">{rangeLabel(week.days)}</span>
            </h2>
            <div className="order-last w-full sm:order-none sm:w-auto sm:flex-1"><WeekLegend week={week} colors={colors} /></div>
            <div className="ml-auto flex gap-2 sm:ml-0">
              <button type="button" disabled={offset === 0} onClick={() => setOffset(0)} aria-label="Coming up"
                className="flex min-h-10 items-center gap-1 rounded-xl border border-border bg-card px-3 text-sm font-bold text-foreground shadow-sm hover:bg-muted disabled:opacity-40">
                <ChevronLeft className="h-4 w-4" /> Coming up
              </button>
              <button type="button" disabled={offset === ROLLING_WEEKS - 1} onClick={() => setOffset(ROLLING_WEEKS - 1)} aria-label="The week after"
                className="flex min-h-10 items-center gap-1 rounded-xl bg-primary px-3 text-sm font-bold text-primary-foreground shadow-sm hover:bg-primary/90 disabled:opacity-40">
                Week after <ChevronRight className="h-4 w-4" />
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
            <div className="space-y-3">
              <p className="text-sm text-muted-foreground" role="status">Getting {pending.join(" and ")}. This takes a few seconds after HomeHub updates.</p>
              <CalendarBones />
            </div>
          ) : (
            <>
              <div className="hidden md:block"><WeekGrid week={week} colors={colors} now={now} today={today} /></div>
              <div className="md:hidden"><DayList week={week} colors={colors} now={now} today={today} /></div>
            </>
          )}
        </>
      )}

      {/* The family's own times, kept here rather than in Settings (which keeps links): what the
          wall screen says out loud, the school-morning "leave in 12 min", and countdowns. */}
      {me?.role === "family" && (
        <section aria-labelledby="calendar-times" className="space-y-4 pt-6">
          <div>
            <h2 id="calendar-times" className="font-serif text-2xl font-bold text-foreground">Reminders, leaving times & countdowns</h2>
            <p className="mt-1 text-muted-foreground">These show on the wall screen.</p>
          </div>
          <TabSection id="reminders" />
          <TabSection id="departures" />
          <TabSection id="countdowns" />
        </section>
      )}
    </div>
    </EventDetailsProvider>
  );
}


/** The week while it loads: a day heading and a few event rows for each of the first days. */
function CalendarBones() {
  return (
    <PageSkeleton label="Loading calendar…" className="!space-y-5">
      {[3, 2, 2].map((events, day) => (
        <div key={day} className="space-y-2">
          <Bone className="h-4 w-28" />
          {Array.from({ length: events }, (_, index) => (
            <div key={index} className="flex items-center gap-3 rounded-2xl border border-border bg-card p-3 shadow-sm">
              <Bone className="h-10 w-1.5 shrink-0 rounded-full" />
              <Bone className="h-3.5 w-16 shrink-0" />
              <Bone className={`h-3.5 ${index % 2 ? "w-1/2" : "w-2/3"}`} />
            </div>
          ))}
        </div>
      ))}
    </PageSkeleton>
  );
}
