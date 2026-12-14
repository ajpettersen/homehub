// ── The School morning view: when it's up ────────────────────────────────────
//
// On school days the wall screen swaps Home for one School morning screen
// (KioskSchoolMorningView.tsx): each kid's morning routine, breakfast and
// lunch, the weather now and at recess, and a big countdown to the bus.
//
//   starts: the kids' first Hatch wake-up today (Rest night lights only, read
//           from Hatch's schedule, never device state), else the parent's
//           start time (Settings → Wall screen → School morning), else an
//           hour before the first morning departure;
//   ends:   10 minutes after the last morning departure, and 10:00 at the latest.
//
// No morning departure means no view (there'd be nothing to count down to).
// Tapping Home leaves it for the rest of the day; a School morning tile on
// Home brings it back while the window lasts. Pure, for
// test/kiosk-school-morning-view.test.mjs.

/** Minutes after the last morning departure the view stays (kids running late, a second bus). */
export const MORNING_END_GRACE_MIN = 10;
/** It never runs past 10:00. */
export const MORNING_LATEST_MIN = 10 * 60;
/** With no Hatch wake-up and no start time, it starts this long before the first departure. */
export const MORNING_FALLBACK_LEAD_MIN = 60;
/** A wake-up earlier than this before the bus (a 4 am feed, a parent's alarm on a Rest) is ignored. */
export const MORNING_MAX_LEAD_MIN = 3 * 60;
/** Departures before noon count as the morning ones (as the School today card). */
const MORNING_UNTIL_MIN = 12 * 60;

export interface SchoolMorningConfig {
  enabled: boolean;
  /** The parent's fallback start, "HH:MM", or null. */
  startTime: string | null;
  /** Today's earliest kids' Hatch wake-up, "HH:MM", or null. */
  hatchWake: string | null;
  /** Today's school breakfast per menu. */
  breakfasts?: Array<{ label: string; items: string[] }>;
}

interface DepartureLike { id: string; name: string; time: string }

export interface MorningWindow<D extends DepartureLike = DepartureLike> {
  /** Minutes since midnight on the screen's clock. */
  start: number;
  end: number;
  /** What started it: the kids' Hatch, the parent's time, or the hour before the bus. */
  startedBy: "hatch" | "time" | "bus";
  /** Today's morning departures, earliest first. */
  departures: D[];
}

const TIME = /^([01]\d|2[0-3]):([0-5]\d)$/;
function minutesOf(time: string | null | undefined): number | null {
  const match = time ? TIME.exec(time) : null;
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}
const minuteOfDay = (now: Date) => now.getHours() * 60 + now.getMinutes() + now.getSeconds() / 60;

/** Today's window, or null (off, not a school day, or no morning departure). */
export function schoolMorningWindow<D extends DepartureLike>(input: {
  config: SchoolMorningConfig | null | undefined; schoolDay: boolean; departures: D[];
}): MorningWindow<D> | null {
  const { config, schoolDay } = input;
  if (!config?.enabled || !schoolDay) return null;
  const departures = input.departures
    .filter(departure => { const at = minutesOf(departure.time); return at !== null && at < MORNING_UNTIL_MIN; })
    .sort((a, b) => minutesOf(a.time)! - minutesOf(b.time)!);
  if (!departures.length) return null;
  const first = minutesOf(departures[0].time)!;
  const last = minutesOf(departures[departures.length - 1].time)!;
  const end = Math.min(last + MORNING_END_GRACE_MIN, MORNING_LATEST_MIN);
  const usable = (at: number | null): at is number => at !== null && at < first && at >= first - MORNING_MAX_LEAD_MIN;
  const hatch = minutesOf(config.hatchWake);
  const time = minutesOf(config.startTime);
  const [start, startedBy] = usable(hatch) ? [hatch, "hatch" as const]
    : usable(time) ? [time, "time" as const]
    : [Math.max(0, first - MORNING_FALLBACK_LEAD_MIN), "bus" as const];
  if (start >= end) return null;
  return { start, end, startedBy, departures };
}

export function inMorningWindow(window: MorningWindow | null, now: Date): boolean {
  if (!window) return false;
  const minute = minuteOfDay(now);
  return minute >= window.start && minute < window.end;
}

/** The departure to count down to: the next one still to come, else the last (it just left). */
export function nextMorningDeparture<D extends DepartureLike>(window: MorningWindow<D>, now: Date): { departure: D; msLeft: number; later: D | null } {
  const at = (departure: D) => {
    const due = new Date(now);
    const minutes = minutesOf(departure.time)!;
    due.setHours(Math.floor(minutes / 60), minutes % 60, 0, 0);
    return due.getTime() - now.getTime();
  };
  const index = window.departures.findIndex(departure => at(departure) > 0);
  const departure = index === -1 ? window.departures[window.departures.length - 1] : window.departures[index];
  return { departure, msLeft: at(departure), later: index === -1 ? null : window.departures[index + 1] ?? null };
}

/** "28:14" under an hour, "1 h 05 min" over it, "Now!" once it's time. */
export function morningCountdownText(msLeft: number): string {
  if (msLeft <= 0) return "Now!";
  const seconds = Math.ceil(msLeft / 1000);
  if (seconds >= 3600) {
    const minutes = Math.ceil(seconds / 60);
    return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")} min`;
  }
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/**
 * Whether the view replaces Home now: in the window, and nobody tapped Home
 * on it today (`awayOn` is the day it was left, kept by the screen).
 */
export function schoolMorningShowing(window: MorningWindow | null, now: Date, today: string, awayOn: string | null): boolean {
  return inMorningWindow(window, now) && awayOn !== today;
}

/** Routines that belong to the morning: they start before noon. */
export function morningRoutines<R extends { startsAt: string }>(routines: R[]): R[] {
  return routines.filter(routine => { const at = minutesOf(routine.startsAt); return at !== null && at < MORNING_UNTIL_MIN; })
    .sort((a, b) => a.startsAt.localeCompare(b.startsAt));
}
