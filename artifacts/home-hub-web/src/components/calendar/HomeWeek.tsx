import { useMemo } from "react";
import { Link } from "wouter";
import { CalendarDays, ChevronRight } from "lucide-react";
import { calendarColors, type CalendarColor } from "@/components/kiosk/KioskCalendar";
import { getLocalDateOnly } from "@/lib/dateOnly";
import { layoutWeek, mondayOf, rangeLabel } from "./week";
import { DayList, WeekGrid, WeekLegend, useAppCalendar, useNow } from "./AppWeek";

/**
 * Home's "This week": the family calendar as a week grid (up to four things a
 * day, "+N more" past that), or the days left this week on a phone. Shows
 * nothing until a calendar is connected; the Calendar page has the rest.
 */
export function HomeWeek({ className = "" }: { className?: string }) {
  const { calendar } = useAppCalendar();
  const now = useNow(60_000);
  const today = getLocalDateOnly(now);
  const colors = useMemo(() => (calendar ? calendarColors(calendar) : new Map<string, CalendarColor>()), [calendar]);
  const week = useMemo(() => layoutWeek(calendar?.events ?? [], mondayOf(today)), [calendar, today]);
  if (!calendar?.configured) return null;
  return (
    <section className={`space-y-3 ${className}`} aria-labelledby="home-week-heading">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h2 id="home-week-heading" className="flex items-baseline gap-2">
          <CalendarDays className="h-5 w-5 self-center text-primary" />
          <span className="font-serif text-2xl font-bold text-foreground">This week</span>
          <span className="text-sm font-semibold text-muted-foreground">{rangeLabel(week.days)}</span>
        </h2>
        <div className="order-last w-full sm:order-none sm:w-auto sm:flex-1"><WeekLegend week={week} colors={colors} /></div>
        <Link href="/calendar" className="ml-auto inline-flex min-h-10 items-center gap-1 rounded-xl px-2 text-sm font-semibold text-primary hover:bg-primary/10 sm:ml-0">
          Calendar <ChevronRight className="h-4 w-4" />
        </Link>
      </div>
      <div className="hidden md:block"><WeekGrid week={week} colors={colors} now={now} today={today} maxPerDay={4} minHeight="10rem" /></div>
      <div className="md:hidden"><DayList week={week} colors={colors} now={now} today={today} fromToday /></div>
    </section>
  );
}
