// Frame mode (Settings → Wall screen → Frame mode): on a schedule the wall
// screen shows one photo in a white mat instead of the dashboard. The server
// only stores the rule; the screen applies it to its own clock.

export interface KioskFrame {
  enabled: boolean;
  /** Days the frame starts on, Sunday = 1 … Saturday = 64 (the reminders' mask). */
  days: number;
  /** "HH:MM". A span past midnight belongs to the day it starts. */
  from: string;
  until: string;
  photoVersion: string;
}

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

/** Whether the wall screen should be showing the framed photo now. */
export function frameIsOn(frame: KioskFrame | null | undefined, now: Date): boolean {
  if (!frame?.enabled || !frame.photoVersion) return false;
  const from = minutes(frame.from);
  const until = minutes(frame.until);
  if (from === null || until === null || from === until) return false;
  const current = now.getHours() * 60 + now.getMinutes();
  const today = now.getDay();
  if (from < until) return onDay(frame.days, today) && current >= from && current < until;
  // 22:00 → 06:00: the evening part is today's, the early hours are yesterday's.
  if (current >= from) return onDay(frame.days, today);
  return current < until && onDay(frame.days, (today + 6) % 7);
}

/** "Every day", "Weekdays", "Weekends" or "Mon, Wed, Fri". */
export function describeFrameDays(days: number): string {
  if ((days & 127) === 127) return "Every day";
  if (days === 62) return "Weekdays";
  if (days === 65) return "Weekends";
  return FRAME_DAYS.filter(day => days & day.bit).map(day => day.label.slice(0, 3)).join(", ") || "No days";
}
