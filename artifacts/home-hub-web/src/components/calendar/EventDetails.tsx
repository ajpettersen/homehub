import React, { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { CalendarDays, Car, Clock, Users } from "lucide-react";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { WorkMark, isWorkEvent } from "@/components/kiosk/KioskCalendar";
import { personStyle } from "@/lib/personColors";
import { eventCalendars, eventWhen, leaveBy } from "@/lib/calendarEventDetails";
import type { WhoChoices } from "@/lib/calendarWho";
import type { AppCalendar } from "./AppWeek";
import { EventWho } from "./EventWho";
import type { CalendarEvent } from "./week";

// Tap an event in the app's Calendar (or Home's Today) to see it whole: when,
// which calendars it's on (one event, even when it was on two), who it's for
// and when to leave. Only what /api/app/calendar already sends: never the
// calendar's description or location, which the server keeps to itself.
// A household admin can change who it's for (EventWho.tsx); everyone else
// sees the list.

const OpenEvent = createContext<((event: CalendarEvent) => void) | null>(null);

/** The opener, or null outside a provider (then events aren't buttons). */
export function useOpenEvent() {
  return useContext(OpenEvent);
}

/**
 * Props that make an event's row open the details: a button to keyboards
 * and screen readers (Enter or Space), a pointer on hover. Empty outside a
 * provider.
 */
export function eventTapProps(open: ((event: CalendarEvent) => void) | null, event: CalendarEvent) {
  if (!open) return {};
  return {
    role: "button" as const,
    tabIndex: 0,
    "aria-haspopup": "dialog" as const,
    onClick: () => open(event),
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(event); }
    },
  };
}

export const TAPPABLE = "cursor-pointer transition-[filter] hover:brightness-95 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary";

/**
 * `calendar` and `reload` (from useAppCalendar) let a household admin change
 * who an event is for: the sheet then shows the event as the latest read has
 * it, and a save reloads the calendar behind it.
 */
export function EventDetailsProvider({ children, calendar, reload }: { children: ReactNode; calendar?: AppCalendar | null; reload?: () => Promise<void> | void }) {
  const [opened, setOpened] = useState<CalendarEvent | null>(null);
  const open = useCallback((next: CalendarEvent) => setOpened(next), []);
  const value = useMemo(() => open, [open]);
  // The same event in the latest read (merged events keep their first copy's id), else as it was tapped.
  const event = opened ? calendar?.events.find(item => item.id === opened.id) ?? opened : null;
  return (
    <OpenEvent.Provider value={value}>
      {children}
      <Dialog open={!!event} onOpenChange={isOpen => { if (!isOpen) setOpened(null); }}>
        <DialogContent className="max-w-md" data-testid="calendar-event-details">
          {event && <EventDetailsBody event={event} who={calendar?.who} reload={reload} />}
        </DialogContent>
      </Dialog>
    </OpenEvent.Provider>
  );
}

function EventDetailsBody({ event, who, reload }: { event: CalendarEvent; who?: WhoChoices; reload?: () => Promise<void> | void }) {
  const calendars = eventCalendars(event);
  const leave = leaveBy(event);
  const people = event.people ?? [];
  return (
    <>
      <DialogHeader>
        <DialogTitle className="flex items-start gap-2 pr-10 text-left text-xl leading-snug">
          {isWorkEvent(event) && <WorkMark className="mt-1 h-4 w-4" />}
          <span className="min-w-0 break-words">{event.title}</span>
        </DialogTitle>
      </DialogHeader>
      <dl className="space-y-3 text-sm">
        <div className="flex gap-3">
          <dt className="pt-0.5 text-muted-foreground"><Clock className="h-4 w-4" aria-label="When" /></dt>
          <dd className="text-foreground">{eventWhen(event)}</dd>
        </div>
        {leave && (
          <div className="flex gap-3">
            <dt className="pt-0.5 text-muted-foreground"><Car className="h-4 w-4" aria-label="Leaving" /></dt>
            <dd className="text-foreground">{leave}</dd>
          </div>
        )}
        <div className="flex gap-3">
          <dt className="pt-0.5 text-muted-foreground"><CalendarDays className="h-4 w-4" aria-label={calendars.length > 1 ? "Calendars" : "Calendar"} /></dt>
          <dd className="text-foreground">
            {calendars.length > 1 ? <>On {calendars.length} calendars: {calendars.join(", ")}</> : calendars[0]}
          </dd>
        </div>
        {who && (event.whoKeys?.length ?? 0) > 0 ? (
          // Remounted when the saved people change, so it starts from what the server now says.
          <EventWho key={`${event.id}|${people.map(person => person.id).join(",")}|${event.peopleChosen ? 1 : 0}`} event={event} who={who} onSaved={reload} />
        ) : people.length > 0 && (
          <div className="flex gap-3">
            <dt className="pt-0.5 text-muted-foreground"><Users className="h-4 w-4" aria-label="Who" /></dt>
            <dd className="flex flex-wrap gap-1.5">
              {people.map(person => (
                <span key={person.id} className="rounded-full px-2 py-0.5 text-xs font-semibold" style={personStyle(person.color)}>{person.name}</span>
              ))}
            </dd>
          </div>
        )}
      </dl>
    </>
  );
}
