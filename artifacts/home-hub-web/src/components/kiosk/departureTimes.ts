// The wall screen's "Leave in 12 minutes" timing (components/kiosk/KioskDepartures.tsx),
// with no React or browser imports so it can be tested on its own. Times are
// the screen's own clock (the household's time zone).

/** Who a departure is for, in their colours. */
export interface DeparturePerson { name: string; color: string | null; initials: string | null }
/**
 * One of today's departures from the summary. `windowMinutes` before it the
 * screen flips to a full-screen countdown; `announce` chimes and says it then
 * and at 5 minutes.
 */
export interface KioskDeparture { id: string; name: string; time: string; windowMinutes: number; announce: boolean; people?: DeparturePerson[] }
export interface KioskCountdown { id: string; name: string; date: string; daysLeft: number; emoji: string | null; source: "countdown" | "calendar" }
/** The calendar event fields "Leave by" needs. */
export interface LeaveByEvent { id: string; title: string; start: string; allDay: boolean; travelMinutes?: number | null }

/** Minutes after a departure that its countdown stays ("Bus now!"), then it closes itself. */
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

export interface ActiveDeparture {
  departure: KioskDeparture;
  /** Whole minutes, rounded up. */
  minutesLeft: number;
  /** Milliseconds until it (negative after). */
  msLeft: number;
  state: "later" | "soon" | "now";
  /** Stable for this departure today, even if a parent changes its time: what "dismissed" and "already said" remember. */
  key: string;
}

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
    return [{ departure, minutesLeft, msLeft, state, due, key: `${departure.id}@${departure.time}` }];
  }).sort((a, b) => a.due - b.due);
  const first = shown[0];
  return first ? { departure: first.departure, minutesLeft: first.minutesLeft, msLeft: first.msLeft, state: first.state, key: first.key } : null;
}

/** "9:58" until it's time (seconds round up, so it never shows 0:00 early). */
export function countdownClock(msLeft: number): string {
  const seconds = Math.max(0, Math.ceil(msLeft / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/**
 * Which spoken line is due right now: "open" in the first minute of the
 * window, "five" in the minute after 5 minutes left. A screen opened later
 * than that says nothing (it never announces something stale).
 */
export function announcementDue(active: ActiveDeparture | null): "open" | "five" | null {
  if (!active || !active.departure.announce) return null;
  const windowMs = active.departure.windowMinutes * 60_000;
  if (active.msLeft <= windowMs && active.msLeft > windowMs - 60_000) return "open";
  if (windowMs > DEPARTURE_SOON_MIN * 60_000 && active.msLeft <= DEPARTURE_SOON_MIN * 60_000 && active.msLeft > (DEPARTURE_SOON_MIN - 1) * 60_000) return "five";
  return null;
}

/** What the screen says: "School bus in 10 minutes. Time to get ready." */
export function announcementText(stage: "open" | "five", departure: KioskDeparture): string {
  return stage === "open"
    ? `${departure.name} in ${departure.windowMinutes} minutes. Time to get ready.`
    : `${departure.name} in ${DEPARTURE_SOON_MIN} minutes.`;
}

/** "7:42" from "07:42". */
export function clockText(time: string): string {
  const [hour, minute] = time.split(":").map(Number);
  return `${hour % 12 || 12}:${String(minute).padStart(2, "0")}`;
}

/** "today", "tomorrow", "23 days". */
export function daysText(days: number): string {
  return days === 0 ? "today" : days === 1 ? "tomorrow" : `${days} days`;
}

/** "Bus in 12 min" / "Bus now": the departure's own name, as the parent typed it. */
export function departureText(active: ActiveDeparture): string {
  return active.state === "now" ? `${active.departure.name} now!` : `${active.departure.name} in ${active.minutesLeft} min`;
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

