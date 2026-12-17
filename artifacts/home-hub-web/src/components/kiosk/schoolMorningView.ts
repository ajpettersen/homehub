// ── The School morning view: when it's up ────────────────────────────────────
//
// On school days the wall screen swaps Home for one School morning screen
// (KioskSchoolMorningView.tsx): a big countdown to the bus, then one column per
// kid (owner, 2026-12-15): their morning routine, today's reminders for them,
// their recess weather, breakfast and lunch.
//
//   starts: the earlier of the kids' first Hatch wake-up today (Rest night
//           lights only, read from Hatch's schedule, never device state, and
//           only within 3 hours before the bus) and the parent's start:
//           Settings → Wall screen → School morning's "Start N minutes before
//           the bus" (counted from the first morning departure), else the
//           older clock-time setting, else 60 minutes before. (Until
//           2026-12-15 a Hatch wake-up won even when it was later than the
//           parent's time, so a late wake started the screen late.)
//   ends:   when the last morning departure leaves (no grace since 2026-12-15:
//           the bus's own full-screen countdown already covers "Now!", and a
//           late kid's routine is still on Kids → Routines).
//
// Each kid's column finishes on its own (`kidColumnState`): when their bus
// leaves, or when everything on it is done, whichever comes first.
//
// No morning departure means no view (there'd be nothing to count down to).
// Tapping Home leaves it for the rest of the day; a School morning tile on
// Home brings it back while the window lasts. Pure, for
// test/kiosk-school-morning-view.test.mjs.

import { NIGHT_CLOCK } from "../../lib/kioskFrame.ts";

/** With no Hatch wake-up and no start time, it starts this long before the first departure. */
export const MORNING_FALLBACK_LEAD_MIN = 60;
/** A wake-up earlier than this before the bus (a 4 am feed, a parent's alarm on a Rest) is ignored. */
export const MORNING_MAX_LEAD_MIN = 3 * 60;
/** Departures before noon count as the morning ones (as the School today card). */
const MORNING_UNTIL_MIN = 12 * 60;

export interface SchoolMorningConfig {
  enabled: boolean;
  /** The older clock-time start, "HH:MM", or null: used only while startLeadMin is null. */
  startTime: string | null;
  /** Start this many minutes before the first morning departure (15–180), or null. Missing from older servers. */
  startLeadMin?: number | null;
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
  /** What started it: the kids' Hatch or the parent's start (whichever is earlier): minutes before the bus, a clock time, or the default hour. */
  startedBy: "hatch" | "lead" | "time" | "bus";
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
  const end = last;
  const usable = (at: number | null): at is number => at !== null && at < first && at >= first - MORNING_MAX_LEAD_MIN;
  const hatch = minutesOf(config.hatchWake);
  const time = minutesOf(config.startTime);
  const lead = typeof config.startLeadMin === "number" && config.startLeadMin > 0 ? Math.min(config.startLeadMin, MORNING_MAX_LEAD_MIN) : null;
  // The parent's start: minutes before the bus, else the older clock time, else the default hour.
  const [parentStart, parentBy] = lead !== null ? [Math.max(0, first - lead), "lead" as const]
    : usable(time) ? [time, "time" as const]
    : [Math.max(0, first - MORNING_FALLBACK_LEAD_MIN), "bus" as const];
  // The earlier of it and a usable Hatch wake-up (a tie counts as the Hatch's).
  const [start, startedBy] = usable(hatch) && hatch <= parentStart ? [hatch, "hatch" as const] : [parentStart, parentBy];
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

const firstName = (name: string) => name.trim().split(/\s+/)[0].toLowerCase();
const morningOnly = <D extends DepartureLike>(departures: D[]) => departures
  .filter(departure => { const at = minutesOf(departure.time); return at !== null && at < MORNING_UNTIL_MIN; })
  .sort((a, b) => minutesOf(a.time)! - minutesOf(b.time)!);

/** Today's last morning departure ("HH:MM"), or null. */
export function lastMorningDeparture(departures: DepartureLike[]): string | null {
  const morning = morningOnly(departures);
  return morning.length ? morning[morning.length - 1].time : null;
}

// ── The verse of the day: the first hours after the night clock (owner, 2026-12-15) ──

/** How many hours it shows when the household hasn't picked (Settings → Wall screen → Verse of the day). */
export const VERSE_DEFAULT_HOURS = 3;

/** The hours the summary's ticker asks for: a whole number 1–12, else the default. */
export function verseHours(ticker: { verseHours?: unknown } | null | undefined): number {
  const hours = ticker?.verseHours;
  return typeof hours === "number" && Number.isInteger(hours) && hours >= 1 && hours <= 12 ? hours : VERSE_DEFAULT_HOURS;
}

/**
 * Whether the ticker's verse shows now: from the moment the night clock ends (`NIGHT_CLOCK.endHour`, 6 AM) for
 * `hours` hours, every day alike, school day or not.
 */
export function verseShowing(now: Date, hours: number = VERSE_DEFAULT_HOURS, night: { endHour: number } = NIGHT_CLOCK): boolean {
  const from = night.endHour * 60;
  const minute = minuteOfDay(now);
  return minute >= from && minute < from + hours * 60;
}

// ── Chores wait for the bus: the routine is the morning's list (owner, 2026-12-15) ──

/** On a school day before the last morning departure, the departure's "HH:MM" (Home holds today's chores until then); else null. */
export function choresWaitUntil(departures: DepartureLike[], schoolDay: boolean, now: Date): string | null {
  if (!schoolDay) return null;
  const last = lastMorningDeparture(departures);
  return last !== null && minuteOfDay(now) < minutesOf(last)! ? last : null;
}

// ── One column per kid ──

interface PersonDeparture extends DepartureLike { people?: Array<{ name: string }> }
interface RoutineLike { kidName: string; startsAt: string; finished: boolean; steps: Array<{ done: boolean }> }

/** A kid's own morning departure (they're on it), else the household's (no one named), else the earliest. */
export function kidDeparture<D extends PersonDeparture>(kidName: string, departures: D[]): D | null {
  const morning = morningOnly(departures);
  const kid = firstName(kidName);
  return morning.find(departure => departure.people?.some(person => firstName(person.name) === kid))
    ?? morning.find(departure => !departure.people?.length)
    ?? morning[0]
    ?? null;
}

/** A routine is done when it's marked finished or every step is ticked. */
export function routineDone(routine: RoutineLike): boolean {
  return routine.finished || (routine.steps.length > 0 && routine.steps.every(step => step.done));
}

/** Every morning routine done (there is at least one): Sports news shows then, as the reward. */
export function allMorningRoutinesDone(routines: RoutineLike[]): boolean {
  const morning = morningRoutines(routines);
  return morning.length > 0 && morning.every(routineDone);
}

/** At most this many columns: three kids side by side is the design; a fourth still fits on a wide screen. */
export const MAX_KID_COLUMNS = 4;

/**
 * The columns, in the household's order (oldest first): kids with a morning routine or a recess time (the school
 * kids; a toddler gets no empty column), then a routine whose kid isn't on the list (a name typed differently).
 * No kid qualifies: every kid. MAX_KID_COLUMNS at most.
 */
export function morningKids<K extends { name: string; color: string | null }, R extends RoutineLike & { kidColor?: string | null }>(
  kids: K[], routines: R[], recessNames: string[] = [],
): Array<{ name: string; color: string | null; routine: R | null }> {
  const morning = morningRoutines(routines);
  const routineOf = (name: string) => morning.find(routine => firstName(routine.kidName) === firstName(name)) ?? null;
  const recess = new Set(recessNames.map(firstName));
  const all = kids.map(kid => ({ name: kid.name, color: kid.color, routine: routineOf(kid.name) }));
  const school = all.filter(column => column.routine || recess.has(firstName(column.name)));
  const strays = morning.filter(routine => !kids.some(kid => firstName(kid.name) === firstName(routine.kidName)))
    .map(routine => ({ name: routine.kidName, color: routine.kidColor ?? null, routine }));
  const columns = [...school, ...strays];
  return (columns.length ? columns : all).slice(0, MAX_KID_COLUMNS);
}

export type KidColumnState = "going" | "done" | "gone";

/** "gone" once their departure has left, "done" once everything on the column is done, else "going". */
export function kidColumnState(input: { departure: DepartureLike | null; done: boolean; now: Date }): KidColumnState {
  const leaves = minutesOf(input.departure?.time);
  if (leaves !== null && minuteOfDay(input.now) >= leaves) return "gone";
  return input.done ? "done" : "going";
}

/** Late start or early release today, one line for every kid's column; null on an ordinary day (or a day off). */
export function schoolDayLine(days: Array<{ date: string; kind: string; time: string | null; delayMinutes: number | null }> | undefined, today: string): string | null {
  const day = days?.find(entry => entry.date === today && (entry.kind === "late" || entry.kind === "early"));
  if (!day) return null;
  const clock = (time: string) => { const [hour, minute] = time.split(":").map(Number); return `${hour % 12 || 12}:${String(minute).padStart(2, "0")}`; };
  if (day.kind === "late") {
    return day.time ? `Late start: school at ${clock(day.time)}` : day.delayMinutes ? `Late start: ${day.delayMinutes} min later` : "Late start today";
  }
  return day.time ? `Early release at ${clock(day.time)}` : "Early release today";
}

// ── What a kid's column gives up first when it doesn't fit ────────────────────
//
// The whole morning routine comes first (owner, 2026-12-17: "even with one-off
// tasks the whole morning routine showing should be prioritized"). Once the
// smallest type is reached, the column's info rows give way one at a time:
// breakfast, recess, the school line, then the reminders (the latest first,
// leaving "+N more reminders"), then that line too. Only after all of them do
// routine steps go behind "+N more". A reminder ticked Done is gone from the
// column (`openReminders`), so it makes room rather than staying as a done row.

export type ColumnRowKind = "reminder" | "school" | "recess" | "breakfast";
/** Which info rows give way first, before any reminder. */
export const COLUMN_DROP_FIRST: ColumnRowKind[] = ["breakfast", "recess", "school"];
/** A column shows at most this many reminder rows; any more are "+N more reminders". */
export const MAX_REMINDER_ROWS = 2;

/** A kid's reminders still to do, by time: Done ones fall off the column. */
export function openReminders<R extends { time: string; doneToday: boolean }>(reminders: R[]): R[] {
  return reminders.filter(reminder => !reminder.doneToday).sort((a, b) => a.time.localeCompare(b.time));
}

/** How many steps of giving way a column has before a routine step may hide. */
export function columnDropLimit(info: Array<{ icon: ColumnRowKind }>): number {
  const first = info.filter(row => COLUMN_DROP_FIRST.includes(row.icon)).length;
  const reminders = info.filter(row => row.icon === "reminder").length;
  return first + Math.min(reminders, MAX_REMINDER_ROWS) + (reminders > 0 ? 1 : 0);
}

/**
 * The info rows a column shows after giving way `drop` times (see above), in
 * their own order, and how many reminders are left to "+N more reminders"
 * (0: no such line, also once that line has given way too).
 */
export function columnRowsShown<R extends { key: string; icon: ColumnRowKind }>(info: R[], drop: number): { rows: R[]; moreReminders: number } {
  const reminders = info.filter(row => row.icon === "reminder");
  const listed = reminders.slice(0, MAX_REMINDER_ROWS);
  const order = [
    ...COLUMN_DROP_FIRST.flatMap(kind => info.filter(row => row.icon === kind)),
    ...[...listed].reverse(),
  ];
  const gone = new Set(order.slice(0, Math.max(0, drop)).map(row => row.key));
  const rows = info.filter(row => (row.icon !== "reminder" || listed.includes(row)) && !gone.has(row.key));
  const hidden = reminders.length - rows.filter(row => row.icon === "reminder").length;
  return { rows, moreReminders: hidden > 0 && drop < columnDropLimit(info) ? hidden : 0 };
}
