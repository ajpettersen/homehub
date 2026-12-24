// How the wall screen's Calendar tab (KioskCalendar.tsx) fits a week without
// cutting titles off (owner, 2026-12-15): each event shows its start time and
// wraps to two lines; when a day is busy the whole week steps its type down
// evenly (CALENDAR_TYPE), and only a day that still can't fit at the smallest
// size shows "+N more". Pure helpers, tested by test/kiosk-calendar-fit.test.mjs.

/**
 * The week's type, largest first. Every day wears the same step: the smallest
 * any day needed. A week starts at WEEK_START_STEP; the weekend's two wide
 * columns start a step larger. `title` is the event's time and title, `icon`
 * the work briefcase, `more` the "+N more" line's height in px.
 */
export const CALENDAR_TYPE = [
  { title: "text-2xl leading-snug", icon: "h-5 w-5", more: 30 },
  { title: "text-xl leading-snug", icon: "h-4 w-4", more: 30 },
  { title: "text-lg leading-snug", icon: "h-4 w-4", more: 30 },
  { title: "text-[17px] leading-snug", icon: "h-3.5 w-3.5", more: 28 },
  { title: "text-base leading-snug", icon: "h-3.5 w-3.5", more: 28 },
  { title: "text-[15px] leading-snug", icon: "h-3.5 w-3.5", more: 28 },
] as const;

export const SMALLEST_TYPE = CALENDAR_TYPE.length - 1;
/** Where seven columns start (the weekend starts at 0). */
export const WEEK_START_STEP = 1;

/**
 * A start time short enough to sit in front of a title in a narrow day:
 * "9am", "6:30pm". The day sheet (tap a day) keeps the full "6:30 PM".
 */
export function shortTime(date: Date): string {
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const hour = hours % 12 === 0 ? 12 : hours % 12;
  return `${hour}${minutes ? `:${String(minutes).padStart(2, "0")}` : ""}${hours < 12 ? "am" : "pm"}`;
}

/**
 * Which of a day's events to show when they don't all fit: a run of rows (in
 * time order) whose heights add up to no more than `room`. It starts at
 * `start` (today: the first event not over yet, so the next thing is never
 * hidden) and goes forward, then back over earlier rows if there's room left.
 * Returns [from, to) indexes.
 */
export function pickRange(heights: number[], room: number, start: number): [number, number] {
  const first = Math.min(Math.max(0, start), heights.length);
  let used = 0;
  let to = first;
  while (to < heights.length && used + heights[to] <= room) used += heights[to++];
  let from = first;
  // Only look back once everything after the start is in.
  if (to === heights.length) while (from > 0 && used + heights[from - 1] <= room) used += heights[--from];
  return [from, to];
}

/**
 * What of a day fits in `room` px, from measured heights: everything when it
 * all fits; otherwise the bars first (they're the day's high points), always
 * leaving room for one event, then as many events as fit, and the rest
 * counted behind a `moreHeight` "+N more" line.
 */
export function fitDayRows({ barHeights, eventHeights, room, moreHeight, start }: {
  barHeights: number[]; eventHeights: number[]; room: number; moreHeight: number; start: number;
}): { bars: number; from: number; to: number; hidden: number } {
  const sum = (list: number[]) => list.reduce((total, height) => total + height, 0);
  const bars = barHeights.length;
  const events = eventHeights.length;
  if (sum(barHeights) + sum(eventHeights) <= room) return { bars, from: 0, to: events, hidden: 0 };
  const budget = room - moreHeight;
  const smallest = events > 0 ? Math.min(...eventHeights) : 0;
  const reserve = events > 0 && budget >= smallest ? smallest : 0;
  let barCount = 0;
  let used = 0;
  while (barCount < bars && used + barHeights[barCount] + reserve <= budget) used += barHeights[barCount++];
  const [from, to] = pickRange(eventHeights, budget - used, start);
  return { bars: barCount, from, to, hidden: bars - barCount + events - (to - from) };
}

/** A day's rows measured one way: its bars, then its events. */
export interface DayHeights { barHeights: number[]; eventHeights: number[] }

/**
 * Whether a day shows its titles on two lines or three, and what of it fits that way, from its two measured
 * copies. Three lines whenever all of the day fits so. Otherwise two while the week can still step its type
 * down (it will), and three at the smallest step: "…" is the last resort (owner, 2026-12-17: nothing on the
 * wall screen is cut off), so a whole title and a longer "+N more" beat a title cut short at two lines. Two
 * only if three would leave the day showing no event at all where two shows one.
 */
export function fitDayLines({ two, three, room, moreHeight, start, smallest }: {
  two: DayHeights; three: DayHeights; room: number; moreHeight: number; start: number; smallest: boolean;
}): { lines: 2 | 3; bars: number; from: number; to: number; hidden: number } {
  const total = (day: DayHeights) => [...day.barHeights, ...day.eventHeights].reduce((sum, height) => sum + height, 0);
  const byThree = fitDayRows({ ...three, room, moreHeight, start });
  if (total(three) <= room) return { lines: 3, ...byThree };
  const byTwo = fitDayRows({ ...two, room, moreHeight, start });
  if (smallest && (byThree.to > byThree.from || byTwo.to === byTwo.from)) return { lines: 3, ...byThree };
  return { lines: 2, ...byTwo };
}
