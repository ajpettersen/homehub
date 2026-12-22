import { clockText } from "../components/kiosk/departureTimes.ts";

// ── Home's time-aware tile (the `staticTile` slot) ──────────────────────────
//
// One small tile that says what's next, by the time of day (AJ, 2026-12-15):
//
//   6:00 → the morning starts    "Today"      school or not, high/low, first event
//   the School morning window    the School morning tile (tap back into routines)
//   after the bus → 3 PM         "Tonight"    dinner, evening events
//   3 PM → 10 PM                 "Tomorrow"   school, bus, first event, high/low, garbage night
//   10 PM → 6 AM                 nothing (the night clock is up)
//
// With no school morning today, "Today" runs until noon and "Tonight" from noon.
// A birthday, the anniversary or a holiday (summary.occasions: first names and
// the occasion only) rides along as the tile's last line. When there are more
// lines than room, the least useful go first (`rank`, not their order on the
// tile): tomorrow's high and low before garbage night, since the header's
// forecast already shows tomorrow. Pure, for test/kiosk-time-tile.test.mjs.

export type TimeTilePhase = "today" | "school" | "tonight" | "tomorrow";

export interface TimeTileLine {
  key: string;
  icon: "school" | "noschool" | "weather" | "event" | "dinner" | "bus" | "trash" | "occasion";
  text: string;
  /** How much it matters: the tile keeps the lowest ranks when there isn't room for every line. */
  rank: number;
}

export interface TimeTile {
  phase: TimeTilePhase;
  title: string;
  lines: TimeTileLine[];
}

export interface TimeTileEvent { title: string; start: string; end: string | null; allDay: boolean; kind?: "family" | "work" }
export interface TimeTileSchoolDay { date: string; kind: "off" | "late" | "early"; time: string | null }
export interface TimeTileOccasion { id: string; text: string; daysAway: number }

export interface TimeTileInput {
  now: Date;
  today: string;
  tomorrow: string;
  /** isSchoolDay (components/kiosk/kioskSchool.ts) for a date. */
  isSchoolDay: (date: string) => boolean;
  /** The school calendar's late starts and early releases (summary.school.days). */
  schoolDays?: TimeTileSchoolDay[];
  /** Every kid who'd go to school is home today (Home today, components/kiosk/homeToday.ts): not "School day". */
  everyoneHome?: boolean;
  /** Today's School morning window, when there is one (schoolMorningView.ts). */
  morning: { start: Date; end: Date } | null;
  weather: { highF: number; lowF: number; forecast?: Array<{ date: string; highF: number; lowF: number }> } | null;
  events: TimeTileEvent[];
  /** Today's planned dinner. */
  dinner: string | null;
  /** summary.tomorrow (missing from older servers). */
  tomorrowInfo?: { morningDeparture: string | null; pickup: "trash" | "trash_recycling" | null } | null;
  occasions?: TimeTileOccasion[];
  /** How many lines fit (the tile's fixed rows). */
  maxLines?: number;
}

/** No tile from this hour… */
export const TILE_NIGHT_FROM = 22;
/** …until this one. */
export const TILE_MORNING_FROM = 6;
/** "Tomorrow" from 3 PM. */
export const TILE_TOMORROW_FROM = 15;
/** Without a school morning, "Today" gives way to "Tonight" at noon. */
const TILE_TONIGHT_FROM_NOSCHOOL = 12;
/** "Evening" events: starting at or after 4 PM. */
const EVENING_FROM = "16:00";

function pad(n: number): string { return String(n).padStart(2, "0"); }
function localDate(date: Date): string { return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`; }
function localClock(date: Date): string { return `${pad(date.getHours())}:${pad(date.getMinutes())}`; }

export function timeTilePhase(now: Date, morning: { start: Date; end: Date } | null): TimeTilePhase | null {
  const hour = now.getHours();
  if (hour >= TILE_NIGHT_FROM || hour < TILE_MORNING_FROM) return null;
  if (hour >= TILE_TOMORROW_FROM) return "tomorrow";
  if (morning) {
    if (now < morning.start) return "today";
    if (now < morning.end) return "school";
    return "tonight";
  }
  return hour < TILE_TONIGHT_FROM_NOSCHOOL ? "today" : "tonight";
}

/** "6:30pm Hockey": the same short time the Calendar uses. */
function eventText(event: TimeTileEvent): string {
  if (event.allDay) return event.title;
  const start = new Date(event.start);
  const hours = start.getHours();
  return `${clockText(localClock(start))}${hours < 12 ? "am" : "pm"} ${event.title}`;
}

/** A day's family events, timed ones in order; all-day ones after (school breaks say "no school" elsewhere). */
function eventsOn(events: TimeTileEvent[], date: string): TimeTileEvent[] {
  const onDay = events.filter(event => event.kind !== "work" && (event.allDay
    ? event.start.slice(0, 10) <= date && date < (event.end && event.end.slice(0, 10) > event.start.slice(0, 10) ? event.end.slice(0, 10) : `${event.start.slice(0, 10)}~`)
    : localDate(new Date(event.start)) === date));
  const timed = onDay.filter(event => !event.allDay).sort((a, b) => a.start.localeCompare(b.start));
  return [...timed, ...onDay.filter(event => event.allDay)];
}

function schoolLine(input: TimeTileInput, date: string, key: string): Omit<TimeTileLine, "rank"> | null {
  const dow = new Date(`${date}T12:00:00`).getDay();
  if (dow === 0 || dow === 6) return null;
  if (!input.isSchoolDay(date)) return { key, icon: "noschool", text: "No school" };
  if (input.everyoneHome && date === input.today) return { key, icon: "noschool", text: "Everyone's home today" };
  const special = input.schoolDays?.find(day => day.date === date && (day.kind === "late" || day.kind === "early"));
  if (special?.kind === "late") return { key, icon: "school", text: special.time ? `Late start · ${clockText(special.time)}` : "Late start" };
  if (special?.kind === "early") return { key, icon: "school", text: special.time ? `Early release · ${clockText(special.time)}` : "Early release" };
  return { key, icon: "school", text: "School day" };
}

function highLow(high: number, low: number): string {
  return `High ${Math.round(high)}° · Low ${Math.round(low)}°`;
}

export function timeTile(input: TimeTileInput): TimeTile | null {
  const phase = timeTilePhase(input.now, input.morning);
  if (!phase) return null;
  if (phase === "school") return { phase, title: "School morning", lines: [] };
  const max = Math.max(1, input.maxLines ?? 4);
  const lines: TimeTileLine[] = [];
  const add = (line: Omit<TimeTileLine, "rank"> | null | undefined, rank: number) => { if (line) lines.push({ ...line, rank }); };
  const nowClock = localClock(input.now);
  const occasion = (input.occasions ?? [])
    .filter(found => phase === "tomorrow" ? found.daysAway <= 1 : found.daysAway === 0)
    .sort((a, b) => a.daysAway - b.daysAway)[0];

  if (phase === "today") {
    add(schoolLine(input, input.today, "school"), 0);
    if (input.weather) add({ key: "weather", icon: "weather", text: highLow(input.weather.highF, input.weather.lowF) }, 3);
    const first = eventsOn(input.events, input.today).find(event => event.allDay || localClock(new Date(event.start)) >= nowClock);
    if (first) add({ key: "event", icon: "event", text: eventText(first) }, 2);
  } else if (phase === "tonight") {
    if (input.dinner) add({ key: "dinner", icon: "dinner", text: `Dinner · ${input.dinner}` }, 0);
    const evening = eventsOn(input.events, input.today)
      .filter(event => !event.allDay && localClock(new Date(event.start)) >= EVENING_FROM);
    // The soonest evening event first; later ones give way.
    for (const [index, event] of evening.entries()) add({ key: `event${index}`, icon: "event", text: eventText(event) }, 2 + index);
    if (lines.length === 0) add({ key: "quiet", icon: "event", text: "Nothing on tonight" }, 0);
  } else {
    const school = schoolLine(input, input.tomorrow, "school");
    const departure = input.tomorrowInfo?.morningDeparture;
    if (school) add(school.icon === "school" && departure ? { ...school, icon: "bus", text: `${school.text} · bus ${clockText(departure)}` } : school, 0);
    const first = eventsOn(input.events, input.tomorrow)[0];
    if (first) add({ key: "event", icon: "event", text: eventText(first) }, 2);
    const day = input.weather?.forecast?.find(found => found.date === input.tomorrow);
    if (day) add({ key: "weather", icon: "weather", text: highLow(day.highF, day.lowF) }, 4);
    const pickup = input.tomorrowInfo?.pickup;
    if (pickup) add({ key: "trash", icon: "trash", text: pickup === "trash_recycling" ? "Garbage & recycling night" : "Garbage night" }, 3);
  }
  // The occasion keeps its place as the last line, and its room, whatever else there is.
  if (occasion) add({ key: `occasion:${occasion.id}`, icon: "occasion", text: occasion.text }, 1);
  if (lines.length === 0) return null;
  return { phase, title: phase === "today" ? "Today" : phase === "tonight" ? "Tonight" : "Tomorrow", lines: keepMostUseful(lines, max) };
}

/** The `max` lowest-ranked lines, in their order on the tile. */
export function keepMostUseful(lines: TimeTileLine[], max: number): TimeTileLine[] {
  if (lines.length <= max) return lines;
  const kept = new Set([...lines].sort((a, b) => a.rank - b.rank).slice(0, Math.max(0, max)));
  return lines.filter(line => kept.has(line));
}
