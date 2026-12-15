// The wall screen's picture frame (Settings → Wall screen → Picture frame):
// one photo shown whole in a warm mat, like a framed print. Two ways it comes
// up, either or both:
//   - idle: after `idleMinutes` with no touch (never during the night clock's hours);
//   - schedule: during set hours, where it replaces the night clock. A tap
//     brings the dashboard back until 2 minutes after the last touch.
// The server only stores the rules; this applies them to the screen's own clock.

export interface KioskFrame {
  /** 0: no idle timing. */
  idleMinutes: number;
  /** Days the frame starts on (Sunday = 1, the reminders' mask) and "HH:MM" times; null: no schedule. */
  schedule: { days: number; from: string; until: string } | null;
  /** Changes whenever the photo does, so the photo is cached by URL. */
  photoVersion: string;
}

/**
 * The night clock's hours (`NightClock` in pages/Kiosk.tsx): from 10 PM until 6 AM the screen shows only a dim
 * clock. The one place these hours live: the verse of the day starts when the night clock ends
 * (components/kiosk/schoolMorningView.ts `verseShowing`), so moving the end, or making it a setting, moves the verse too.
 * The wall app's backlight dimming follows the night clock itself (lib/wallAppNight.ts); its fallback when the page
 * goes quiet has the same hours in NightDim.isNight (artifacts/wall-screen-android), which needs changing with these.
 */
export const NIGHT_CLOCK = { startHour: 22, endHour: 6 } as const;

/** Whether `hour` (0–23, the screen's clock) is in the night clock's hours. */
export function inNightClockHours(hour: number, night: { startHour: number; endHour: number } = NIGHT_CLOCK): boolean {
  return night.startHour > night.endHour ? hour >= night.startHour || hour < night.endHour : hour >= night.startHour && hour < night.endHour;
}

/** During scheduled hours, how long after the last touch the dashboard stays up. */
export const FRAME_PEEK_MS = 2 * 60_000;

export const FRAME_DAYS: { bit: number; short: string; label: string }[] = [
  { bit: 2, short: "M", label: "Monday" },
  { bit: 4, short: "T", label: "Tuesday" },
  { bit: 8, short: "W", label: "Wednesday" },
  { bit: 16, short: "T", label: "Thursday" },
  { bit: 32, short: "F", label: "Friday" },
  { bit: 64, short: "S", label: "Saturday" },
  { bit: 1, short: "S", label: "Sunday" },
];

function minutes(clock: string): number | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(clock);
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

function onDay(days: number, weekday: number): boolean {
  return (days & (1 << weekday)) !== 0;
}

/** Whether `now` (the screen's clock) is inside the schedule. A span past midnight belongs to the day it starts. */
export function frameScheduledNow(schedule: KioskFrame["schedule"] | undefined, now: Date): boolean {
  if (!schedule) return false;
  const from = minutes(schedule.from);
  const until = minutes(schedule.until);
  if (from === null || until === null || from === until) return false;
  const current = now.getHours() * 60 + now.getMinutes();
  const today = now.getDay();
  if (from < until) return onDay(schedule.days, today) && current >= from && current < until;
  // 22:00 → 06:00: the evening part is today's, the early hours are yesterday's.
  if (current >= from) return onDay(schedule.days, today);
  return current < until && onDay(schedule.days, (today + 6) % 7);
}

export interface FrameClock {
  now: number;
  /** The last real touch (0 if none since the page loaded). */
  lastTouch: number;
  /** The last moment anything kept the frame away (a timer, Talk…); 0 if never. */
  lastBusy: number;
  /** When the page loaded: counts as activity for the idle timing, not for the schedule. */
  loadedAt: number;
  /** The night clock's hours (10 pm to 6 am): the idle frame stays away, the night clock has them. */
  night: boolean;
}

/** Whether the frame should be showing now (anything blocking it is handled by the caller). */
export function frameDue(frame: KioskFrame | null | undefined, clock: FrameClock): boolean {
  if (!frame) return false;
  if (frameScheduledNow(frame.schedule, new Date(clock.now))) {
    return clock.now - Math.max(clock.lastTouch, clock.lastBusy) >= FRAME_PEEK_MS;
  }
  if (frame.idleMinutes > 0 && !clock.night) {
    return clock.now - Math.max(clock.lastTouch, clock.lastBusy, clock.loadedAt) >= frame.idleMinutes * 60_000;
  }
  return false;
}

/** "Every day", "Weekdays", "Weekends" or "Mon, Wed, Fri". */
export function describeFrameDays(days: number): string {
  if ((days & 127) === 127) return "Every day";
  if (days === 62) return "Weekdays";
  if (days === 65) return "Weekends";
  return FRAME_DAYS.filter(day => days & day.bit).map(day => day.label.slice(0, 3)).join(", ") || "No days";
}
