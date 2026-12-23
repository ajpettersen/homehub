import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { CalendarDays, ChevronRight } from "lucide-react";
import { calendarColors, type CalendarColor } from "@/components/kiosk/KioskCalendar";
import { getLocalDateOnly, getResolvedTimeZone } from "@/lib/dateOnly";
import { todayLineParts, type TodayLineData } from "@/lib/todayLine";
import { barsOn, layoutWeek, mondayOf, weekdayLong } from "./week";
import { BarPill, EventRow, useAppCalendar, useNow } from "./AppWeek";
import { EventDetailsProvider } from "./EventDetails";

/**
 * Home's "Today": the family calendar's events for today only (owner,
 * 2026-12-14: the week lives on the Calendar tab, not twice). With no
 * calendar connected it's one line instead: tonight's dinner and the next
 * departure (survey, 2026-12-15), or nothing when there's neither.
 */
export function HomeToday({ className = "" }: { className?: string }) {
  const { calendar, retry } = useAppCalendar();
  const now = useNow(60_000);
  const today = getLocalDateOnly(now);
  const colors = useMemo(() => (calendar ? calendarColors(calendar) : new Map<string, CalendarColor>()), [calendar]);
  const week = useMemo(() => layoutWeek(calendar?.events ?? [], mondayOf(today)), [calendar, today]);
  if (!calendar) return null;
  if (!calendar.configured) return <TodayLine className={className} now={now} />;
  const index = week.days.indexOf(today);
  const bars = index < 0 ? [] : barsOn(week, index);
  const events = index < 0 ? [] : week.timed[index];
  return (
    <EventDetailsProvider calendar={calendar} reload={retry}>
    <section className={`space-y-2 ${className}`} aria-labelledby="home-today-heading">
      <div className="flex items-center gap-2">
        <h2 id="home-today-heading" className="flex items-baseline gap-2 text-lg font-semibold text-foreground">
          Today <span className="text-sm font-normal text-muted-foreground">{weekdayLong(today)}</span>
        </h2>
        <Link href="/calendar" className="ml-auto inline-flex min-h-11 items-center sm:min-h-10 gap-0.5 rounded-lg px-1.5 text-sm font-medium text-muted-foreground hover:text-foreground">
          This week <ChevronRight className="h-4 w-4" aria-hidden />
        </Link>
      </div>
      <div className="rounded-2xl border border-border bg-card p-2">
        {bars.length > 0 && (
          <div className="mb-1 space-y-1 px-1 pt-1">
            {bars.map(bar => (
              <BarPill key={`${bar.event.id}:${bar.from}`} bar={{ event: bar.event, openStart: bar.from < index, openEnd: bar.to > index }} colors={colors} className="h-7" />
            ))}
          </div>
        )}
        {events.length > 0 && (
          <ul className="space-y-0.5">
            {events.map(event => <EventRow key={event.id} event={event} colors={colors} now={now} dayPast={false} />)}
          </ul>
        )}
        {bars.length === 0 && events.length === 0 && <p className="px-2 py-1.5 text-sm text-muted-foreground">Nothing on the calendar today.</p>}
      </div>
    </section>
    </EventDetailsProvider>
  );
}

async function readTodayLine(): Promise<TodayLineData> {
  const response = await fetch(`/api/app/today-line?timezone=${encodeURIComponent(getResolvedTimeZone())}`, { credentials: "include", cache: "no-store" });
  if (!response.ok) throw new Error(String(response.status));
  const body = await response.json() as Partial<TodayLineData>;
  return { dinner: typeof body.dinner === "string" ? body.dinner : null, departures: Array.isArray(body.departures) ? body.departures : [] };
}

function TodayLine({ className, now }: { className: string; now: Date }) {
  const { data } = useQuery({ queryKey: ["app-today-line"], queryFn: readTodayLine, retry: false, staleTime: 5 * 60_000 });
  const hhmm = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  const parts = todayLineParts(data, hhmm);
  if (parts.length === 0) return null;
  return (
    <section className={`flex min-w-0 items-start gap-2 rounded-2xl border border-border bg-card px-4 py-3 ${className}`} aria-label="Today" data-testid="home-today-line">
      <CalendarDays className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
      {/* Wraps rather than truncating (a long dinner hid the bus time on phones); a short part like "Bus at 7:42 AM" stays whole. */}
      <p className="min-w-0 break-words text-sm leading-5 text-foreground">
        <span className="font-bold">Today</span>
        {parts.map(part => <span key={part} className={part.length <= 28 ? "whitespace-nowrap" : undefined}><span className="px-1.5 text-muted-foreground" aria-hidden="true">·</span>{part}</span>)}
      </p>
    </section>
  );
}
