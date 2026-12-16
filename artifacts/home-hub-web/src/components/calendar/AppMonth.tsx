import { useMemo } from "react";
import { colorOf, type CalendarColor } from "@/components/kiosk/KioskCalendar";
import { EventRow } from "./AppWeek";
import { TAPPABLE, eventTapProps, useOpenEvent } from "./EventDetails";
import { eventsByDay, monthOf, monthWeeks } from "./month";
import { dayNumber, timeLabel, weekdayLong, weekdayShort, type CalendarEvent } from "./week";

// Calendar → Month: a plain month grid. Each day shows a few one-line events
// (a coloured dot, the time, the title) and "+N more"; tapping a day lists
// it in full underneath. Below laptop width (phones, tablets) the cells show
// only dots: a time alone in a narrow cell overflowed into the next day.

const SHOWN_PER_DAY = 3;

export function MonthGrid({ month, events, colors, now, today, selected, onSelect }: {
  month: string;
  events: CalendarEvent[];
  colors: Map<string, CalendarColor>;
  now: Date;
  today: string;
  selected: string | null;
  onSelect: (day: string) => void;
}) {
  const weeks = useMemo(() => monthWeeks(month), [month]);
  const byDay = useMemo(() => eventsByDay(events, weeks.flat()), [events, weeks]);
  const picked = selected && byDay.has(selected) ? selected : null;
  const pickedEvents = picked ? byDay.get(picked) ?? [] : [];
  const openEvent = useOpenEvent();

  return (
    <div className="space-y-4">
      <div className="overflow-hidden rounded-2xl border border-border bg-card shadow-sm">
        <div className="grid grid-cols-7 border-b border-border">
          {weeks[0].map(day => (
            <div key={day} className="px-1 py-2 text-center text-xs font-medium uppercase tracking-wide text-muted-foreground lg:px-2 lg:text-left">
              {weekdayShort(day)}
            </div>
          ))}
        </div>
        {weeks.map(week => (
          <div key={week[0]} className="grid grid-cols-7 border-b border-border last:border-b-0">
            {week.map(day => {
              const dayEvents = byDay.get(day) ?? [];
              const inMonth = monthOf(day) === month;
              const isToday = day === today;
              const isPicked = day === picked;
              const shown = dayEvents.slice(0, dayEvents.length > SHOWN_PER_DAY ? SHOWN_PER_DAY - 1 : SHOWN_PER_DAY);
              const more = dayEvents.length - shown.length;
              return (
                <button
                  key={day}
                  type="button"
                  onClick={() => onSelect(day)}
                  aria-pressed={isPicked}
                  aria-label={`${weekdayLong(day)}: ${dayEvents.length === 0 ? "nothing planned" : `${dayEvents.length} ${dayEvents.length === 1 ? "event" : "events"}`}`}
                  className={`flex min-h-16 min-w-0 flex-col items-stretch gap-1 border-r border-border p-1 text-left last:border-r-0 hover:bg-muted/50 md:min-h-20 lg:min-h-28 lg:p-1.5 ${
                    isPicked ? "bg-primary/10" : isToday ? "bg-primary/[0.04]" : ""} ${inMonth ? "" : "bg-muted/30"}`}
                >
                  <span className={`flex h-6 w-6 items-center justify-center self-center rounded-full text-sm lg:self-start ${
                    isToday ? "bg-primary font-bold text-primary-foreground" : inMonth ? "text-foreground" : "text-muted-foreground/70"}`}>
                    {dayNumber(day)}
                  </span>
                  {/* Phones and tablets: a dot per event (up to four). */}
                  {dayEvents.length > 0 && (
                    <span className="flex flex-wrap justify-center gap-0.5 lg:hidden" aria-hidden="true">
                      {dayEvents.slice(0, 4).map(event => <span key={event.id} style={colorOf(colors, event).vars} className={`h-1.5 w-1.5 rounded-full ${colorOf(colors, event).dot}`} />)}
                    </span>
                  )}
                  {/* Laptop and wider: one line per event. */}
                  <span className={`hidden min-w-0 flex-col gap-0.5 lg:flex ${day < today ? "opacity-60" : ""}`}>
                    {shown.map(event => {
                      const color = colorOf(colors, event);
                      return (
                        <span key={event.id} style={color.vars} className="flex min-w-0 items-center gap-1 text-xs leading-5">
                          <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${color.dot}`} aria-hidden="true" />
                          {!event.allDay && <span className={`shrink-0 tabular-nums ${color.text}`}>{timeLabel(event.start)}</span>}
                          <span className="min-w-0 truncate text-foreground">{event.title}</span>
                        </span>
                      );
                    })}
                    {more > 0 && <span className="text-xs font-medium text-primary">+{more} more</span>}
                  </span>
                </button>
              );
            })}
          </div>
        ))}
      </div>

      {picked && (
        <section aria-labelledby="month-day-heading" className="rounded-2xl border border-border bg-card p-3 shadow-sm">
          <h3 id="month-day-heading" className="px-2 pb-1 font-bold text-foreground">{weekdayLong(picked)}</h3>
          {pickedEvents.length === 0 ? (
            <p className="px-2 py-2 text-sm text-muted-foreground">Nothing planned.</p>
          ) : (
            <ul className="space-y-0.5">
              {pickedEvents.map(event => event.allDay ? (
                <li key={event.id} style={colorOf(colors, event).vars} {...eventTapProps(openEvent, event)} className={`flex min-h-11 items-center gap-3 rounded-lg px-2 py-1.5 ${openEvent ? TAPPABLE : ""}`}>
                  <span className={`h-6 w-1.5 shrink-0 rounded-full ${colorOf(colors, event).dot}`} aria-hidden="true" />
                  <span className={`w-[4.75rem] shrink-0 text-sm ${colorOf(colors, event).text}`}>All day</span>
                  <span className="min-w-0 flex-1 text-sm leading-snug text-foreground">{event.title}</span>
                </li>
              ) : <EventRow key={event.id} event={event} colors={colors} now={now} dayPast={picked < today} />)}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}
