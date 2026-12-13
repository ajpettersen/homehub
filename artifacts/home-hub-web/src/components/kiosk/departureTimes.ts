// The wall screen's "Leave in 12 minutes" timing (components/kiosk/KioskDepartures.tsx),
// with no React or browser imports so it can be tested on its own. Times are
// the screen's own clock (the household's time zone).

export interface KioskDeparture { id: string; name: string; time: string; windowMinutes: number; chime: boolean }
export interface KioskCountdown { id: string; name: string; date: string; daysLeft: number; emoji: string | null; source: "countdown" | "calendar" }
/** The calendar event fields "Leave by" needs. */
export interface LeaveByEvent { id: string; title: string; start: string; allDay: boolean; travelMinutes?: number | null }

/** Minutes after a departure that its banner stays ("Bus now"). */
export const DEPARTURE_GRACE_MIN = 3;
/** The countdown turns amber from here. */
export const DEPARTURE_SOON_MIN = 5;
/** Today at "HH:MM" on the screen's own clock. */
function todayAt(time: string, now: Date): Date {
  const [hour, minute] = time.split(":").map(Number);
  const at = new Date(now);
  at.setHours(hour, minute, 0, 0);
  return at;
}

export interface ActiveDeparture { departure: KioskDeparture; minutesLeft: number; state: "later" | "soon" | "now" }

/**
 * The departure to show now, if any: from `windowMinutes` before it until a
 * few minutes after. The earliest wins when two overlap. Minutes round up,
 * so "1 min" stays until it's really time.
 */
export function activeDeparture(departures: KioskDeparture[], now: Date): ActiveDeparture | null {
  const shown = departures.flatMap(departure => {
    const due = todayAt(departure.time, now).getTime();
    const msLeft = due - now.getTime();
    if (msLeft > departure.windowMinutes * 60_000 || msLeft <= -DEPARTURE_GRACE_MIN * 60_000) return [];
    const minutesLeft = Math.max(0, Math.ceil(msLeft / 60_000));
    const state = minutesLeft === 0 ? "now" as const : minutesLeft <= DEPARTURE_SOON_MIN ? "soon" as const : "later" as const;
    return [{ departure, minutesLeft, state, due }];
  }).sort((a, b) => a.due - b.due);
  const first = shown[0];
  return first ? { departure: first.departure, minutesLeft: first.minutesLeft, state: first.state } : null;
}

/** "Bus in 12 min" / "Bus now": the departure's own name, as the parent typed it. */
export function departureText(active: ActiveDeparture): string {
  return active.state === "now" ? `${active.departure.name} now` : `${active.departure.name} in ${active.minutesLeft} min`;
}

/**
 * The next of today's timed events a parent set a travel time for, with when
 * to leave: shown from an hour before leaving until a few minutes after.
 * Nothing is guessed: no travel time, no line.
 */
export function nextLeaveBy(events: LeaveByEvent[], now: Date): { title: string; leaveAt: Date; minutesLeft: number } | null {
  const found = events.flatMap(event => {
    if (event.allDay || !event.travelMinutes) return [];
    const start = new Date(event.start);
    if (Number.isNaN(start.getTime()) || start.toDateString() !== now.toDateString() || start.getTime() <= now.getTime()) return [];
    const leaveAt = new Date(start.getTime() - event.travelMinutes * 60_000);
    const msLeft = leaveAt.getTime() - now.getTime();
    if (msLeft > 60 * 60_000 || msLeft <= -DEPARTURE_GRACE_MIN * 60_000) return [];
    return [{ title: event.title, leaveAt, minutesLeft: Math.max(0, Math.ceil(msLeft / 60_000)) }];
  }).sort((a, b) => a.leaveAt.getTime() - b.leaveAt.getTime());
  return found[0] ?? null;
}

