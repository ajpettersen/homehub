import { useMemo } from "react";
import { Link } from "wouter";
import { CalendarDays, ChevronRight } from "lucide-react";
import { calendarColors, type CalendarColor } from "@/components/kiosk/KioskCalendar";
import { getLocalDateOnly } from "@/lib/dateOnly";
import { layoutWeek, mondayOf } from "./week";
import { DayList, useAppCalendar, useNow } from "./AppWeek";

/**
 * Home's "Today": the family calendar's events for today only (owner,
 * 2026-12-14: the week lives on the Calendar tab, not twice). Shows nothing
 * until a calendar is connected.
 */
export function HomeToday({ className = "" }: { className?: string }) {
  const { calendar } = useAppCalendar();
  const now = useNow(60_000);
  const today = getLocalDateOnly(now);
  const colors = useMemo(() => (calendar ? calendarColors(calendar) : new Map<string, CalendarColor>()), [calendar]);
  const week = useMemo(() => layoutWeek(calendar?.events ?? [], mondayOf(today)), [calendar, today]);
  if (!calendar?.configured) return null;
  return (
    <section className={`space-y-3 ${className}`} aria-labelledby="home-today-heading">
      <div className="flex items-center gap-2">
        <h2 id="home-today-heading" className="flex items-center gap-2">
          <CalendarDays className="h-5 w-5 text-primary" />
          <span className="font-serif text-2xl font-bold text-foreground">Today</span>
        </h2>
        <Link href="/calendar" className="ml-auto inline-flex min-h-10 items-center gap-1 rounded-xl px-2 text-sm font-semibold text-primary hover:bg-primary/10">
          This week <ChevronRight className="h-4 w-4" />
        </Link>
      </div>
      <DayList week={week} colors={colors} now={now} today={today} todayOnly />
    </section>
  );
}
