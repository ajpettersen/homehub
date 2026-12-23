// ── When a kid's routine is open: the one rule ───────────────────────────────
//
// Two identical copies: api-server src/lib/routineWindowRules.ts (the server's
// checks: a step ticked, Start, Homie's read) and home-hub-web src/lib/
// routineWindow.ts (the wall screen: the pop-up, Home's pill, Kids →
// Routines). `test:routine-window` fails if they differ by a byte.
//
// Owner, 2026-12-23 ("No morning routine notification on non school days,
// maybe ability to turn it on once awake?" and "First hatch triggers morning
// routine"). A morning routine (its set window starts before noon):
//
//   - school day: opens at its set start, or at the first kid's Hatch wake-up
//     that morning if that's earlier; closes at its set end;
//   - day off (the routine is on today but there's no school: a break, a
//     holiday, a no-school day): nothing at the set time. It opens when the
//     first kid's Hatch wake-up goes off, or when a kid taps Start on Kids →
//     Routines, and stays open as long as its set window (an hour for 6:45 to
//     7:45), never past noon. No Hatch wake-up and no Start: closed all day.
//     Once a window has closed, a kid can Start it again (an early or
//     accidental tap mustn't lock the others out), and a Start whose window
//     closed before the Hatch went off doesn't stop the Hatch opening it.
//
// A Hatch wake-up more than three hours before the set start (a 4 am feed) is
// ignored, as the School morning view ignores one three hours before the bus.
// After school and bedtime routines keep their set window, and the server
// takes their ticks at any time, as it always has (tickAllowedAt).
//
// Pure, with no imports: the wall screen's own clock and the server's clock in
// the screen's time zone both come in as minutes since midnight.

/** Routines whose set window starts before this (minutes since midnight) are the morning ones. */
export const MORNING_UNTIL_MIN = 12 * 60;
/** A Hatch wake-up earlier than this before the set start is ignored; Start is offered from then too. */
export const HATCH_MAX_LEAD_MIN = 3 * 60;
/** The server takes a tick this long before a window opens and after it closes (clocks differ, a tap in flight). */
export const TICK_EARLY_MIN = 2;
export const TICK_LATE_MIN = 5;

export interface RoutineDay {
  /** Whether today is a school day (the wall screen's isSchoolDay). */
  schoolDay: boolean;
  /** Today's first kids' Hatch wake-up, "HH:MM", or null. */
  hatchWake: string | null;
}

export interface RoutineTimes {
  /** The set window, "HH:MM". */
  startsAt: string;
  endsAt: string;
  /** When a kid last tapped Start today ("HH:MM", the server's minute in the screen's zone); null or missing: nobody did. */
  startedAt?: string | null;
}

export type RoutineOpenedBy = "set" | "hatch" | "start";

/** A stretch of today the routine is open: minutes since midnight, `end` not included. */
export interface RoutineSpan { start: number; end: number; by: RoutineOpenedBy }

export interface RoutineWindow {
  /** "set": not a morning routine (unchanged); "school": a school day's morning; "dayOff": a morning with no school. */
  kind: "set" | "school" | "dayOff";
  /** The set start, minutes since midnight. */
  setStart: number;
  /** When it's open today, earliest first. Empty on a day off nobody has started and no Hatch opens. */
  spans: RoutineSpan[];
  /** Day off only: Start may be tapped from this minute until noon, while it isn't open. Null otherwise. */
  startFrom: number | null;
  /** A kid has tapped Start today (the latest tap's window is in `spans`). */
  started: boolean;
}

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;

/** "HH:MM" as minutes since midnight, or null. */
export function routineMinutes(time: string | null | undefined): number | null {
  const match = typeof time === "string" ? TIME.exec(time) : null;
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

/** Minutes since midnight as "HH:MM". */
export function routineClock(minutes: number): string {
  const whole = Math.max(0, Math.min(24 * 60 - 1, Math.floor(minutes)));
  return `${String(Math.floor(whole / 60)).padStart(2, "0")}:${String(whole % 60).padStart(2, "0")}`;
}

/** A morning routine: its set window starts before noon. */
export function isMorningRoutine(startsAt: string): boolean {
  const start = routineMinutes(startsAt);
  return start !== null && start < MORNING_UNTIL_MIN;
}

/** Today's window for one routine. */
export function routineWindow(times: RoutineTimes, day: RoutineDay): RoutineWindow {
  const start = routineMinutes(times.startsAt);
  const end = routineMinutes(times.endsAt);
  if (start === null || end === null || end <= start) return { kind: "set", setStart: start ?? 0, spans: [], startFrom: null, started: false };
  if (start >= MORNING_UNTIL_MIN) return { kind: "set", setStart: start, spans: [{ start, end, by: "set" }], startFrom: null, started: false };
  const hatch = routineMinutes(day.hatchWake);
  const hatchUsable = hatch !== null && hatch >= start - HATCH_MAX_LEAD_MIN;
  if (day.schoolDay) {
    // The earlier of the set start and the Hatch (a later Hatch changes nothing).
    const early = hatchUsable && hatch! < start;
    return { kind: "school", setStart: start, spans: [{ start: early ? hatch! : start, end, by: early ? "hatch" : "set" }], startFrom: null, started: false };
  }
  // A day off: as long as the set window from when it opened, never past noon.
  const length = end - start;
  const from = (at: number, by: RoutineOpenedBy): RoutineSpan => ({ start: at, end: Math.min(at + length, MORNING_UNTIL_MIN), by });
  const startedAt = routineMinutes(times.startedAt);
  const started = startedAt !== null && startedAt < MORNING_UNTIL_MIN;
  const spans: RoutineSpan[] = [];
  const startSpan = started ? from(startedAt!, "start") : null;
  // The Hatch opens it, unless a Start's window was already open when it went off (that was the opening: no
  // second pop-up mid-routine). A Start whose window closed before the Hatch (a 5:30 tap) doesn't count.
  const startCoversHatch = startSpan !== null && hatchUsable && startSpan.start <= hatch! && hatch! < startSpan.end;
  if (hatchUsable && hatch! < MORNING_UNTIL_MIN && !startCoversHatch) spans.push(from(hatch!, "hatch"));
  // The latest Start (slept past the Hatch's hour, or started again once a window closed).
  if (startSpan) spans.push(startSpan);
  spans.sort((a, b) => a.start - b.start);
  return { kind: "dayOff", setStart: start, spans, startFrom: Math.max(0, start - HATCH_MAX_LEAD_MIN), started };
}

/**
 * When a span counts as open on the screen. One a kid just started counts from
 * a couple of minutes before the server's minute: the screen's clock can be a
 * little behind the server's (or its minute tick not yet run), and a kid who
 * tapped Start mustn't see "No routine right now". The server takes ticks from
 * then too (tickAllowedAt).
 */
function opensAt(span: RoutineSpan): number {
  return span.by === "start" ? span.start - TICK_EARLY_MIN : span.start;
}

/** The span open at `minute`, or null. */
export function openSpanAt(window: RoutineWindow, minute: number): RoutineSpan | null {
  return window.spans.find(span => minute >= opensAt(span) && minute < span.end) ?? null;
}

/** The next span to open after `minute`, or null. */
export function nextSpanAfter(window: RoutineWindow, minute: number): RoutineSpan | null {
  return window.spans.find(span => opensAt(span) > minute) ?? null;
}

/**
 * Whether Start can open it now: a day off, not open, from three hours before
 * the set start until noon. Again after a window closed, too, so one early or
 * accidental tap can't lock a brother or sister out for the day (the server's
 * daily cap bounds the taps; stars are still paid once a day).
 */
export function canStartAt(window: RoutineWindow, minute: number): boolean {
  return window.kind === "dayOff" && window.startFrom !== null
    && minute >= window.startFrom && minute < MORNING_UNTIL_MIN && !openSpanAt(window, minute);
}

/**
 * Whether the server takes a step ticked (or unticked) at `minute`. Only
 * morning routines are checked: after school and bedtime routines take ticks
 * at any time, as they always have (the screen still closes their view at the
 * window's end). A morning routine: while it's open, give or take a couple of
 * minutes. On a school day it is also on the School morning view, which runs
 * from the earlier of the Hatch and the parent's start until the bus (and a
 * late kid finishes there), so it takes those from three hours before the set
 * start until noon.
 */
export function tickAllowedAt(window: RoutineWindow, minute: number): boolean {
  if (window.kind === "set") return true;
  if (window.spans.some(span => minute >= span.start - TICK_EARLY_MIN && minute < span.end + TICK_LATE_MIN)) return true;
  return window.kind === "school" && minute >= window.setStart - HATCH_MAX_LEAD_MIN && minute < MORNING_UNTIL_MIN;
}
