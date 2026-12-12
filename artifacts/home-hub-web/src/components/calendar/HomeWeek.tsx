import { useMemo } from "react";
import { CalendarDays } from "lucide-react";
import { HomeSectionHeading, HomeSectionLink } from "@/components/home/HomeParts";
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
    <section className={`space-y-2.5 ${className}`} aria-labelledby="home-week-heading">
      <HomeSectionHeading
        id="home-week-heading"
        icon={<CalendarDays />}
        title={<><span className="md:hidden">Coming up</span><span className="hidden md:inline">This week</span></>}
        extra={<span className="hidden text-sm text-muted-foreground sm:inline">{rangeLabel(week.days)}</span>}
        action={<HomeSectionLink href="/calendar">Calendar</HomeSectionLink>}
      />
      <div className="hidden md:block"><WeekLegend week={week} colors={colors} /></div>
      <div className="hidden md:block"><WeekGrid week={week} colors={colors} now={now} today={today} maxPerDay={4} minHeight="9rem" /></div>
      {/* Phones: today and tomorrow; the Calendar tab has the rest. */}
      <div className="md:hidden"><DayList week={week} colors={colors} now={now} today={today} fromToday limit={2} /></div>
    </section>
  );
}
