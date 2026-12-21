// How a wall screen reminder repeats, for Calendar → Reminders
// (components/settings/WallScreenRemindersSection.tsx): on days of the week
// (`days`, Sunday = bit 0, as the server), on school rotation days
// (`rotationDays`, Day 1–6, migration 0141) or on one date (`onDate`).
// Exactly one; the server checks that too (api-server lib/reminders.ts).
// No imports, so test:reminder-schedule can load it in Node.

export const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export const REMINDER_PRESETS: Array<{ label: string; days: number }> = [
  { label: "Every day", days: 127 },
  { label: "School nights", days: 0b0011111 }, // Sun–Thu
  { label: "School days", days: 0b0111110 }, // Mon–Fri
  { label: "Weekends", days: 0b1000001 },
];
/** The school's rotation ("Day 1" to "Day 6"), the same six days the server knows. */
export const ROTATION_DAYS = 6;

export type RepeatMode = "repeat" | "rotation" | "once";
export const REPEAT_MODE_LABELS: Record<RepeatMode, string> = { repeat: "Weekdays", rotation: "Rotation day", once: "One day" };

export interface ReminderSchedule {
  days: number;
  onDate: string | null;
  rotationDays?: number[] | null;
}

/** "Day 3", "Day 1, Day 4": a reminder that repeats on school rotation days. */
export function rotationLabel(rotationDays: number[]): string {
  return [...rotationDays].sort((a, b) => a - b).map(day => `Day ${day}`).join(", ");
}

/** What the reminder list says about when one goes off. */
export function scheduleLabel(reminder: ReminderSchedule): string {
  if (reminder.rotationDays && reminder.rotationDays.length > 0) return rotationLabel(reminder.rotationDays);
  if (reminder.onDate) {
    return `Once, ${new Date(`${reminder.onDate}T12:00:00`).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}`;
  }
  const preset = REMINDER_PRESETS.find(item => item.days === reminder.days);
  if (preset) return preset.label;
  return DAY_NAMES.filter((_, index) => reminder.days & (1 << index)).join(", ");
}

/** Which repeat kind an existing reminder uses. */
export function repeatModeOf(reminder: ReminderSchedule): RepeatMode {
  if (reminder.rotationDays && reminder.rotationDays.length > 0) return "rotation";
  return reminder.onDate ? "once" : "repeat";
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A one-time reminder whose day is over: its date is before `today`, the
 * browser's local day as YYYY-MM-DD (`getLocalDateOnly()`, never a UTC date,
 * which is already tomorrow on a US evening). Today's stays until the day
 * ends; weekday and rotation-day reminders never pass. A date that isn't
 * YYYY-MM-DD counts as not past, so nothing is hidden by mistake.
 */
export function isPastOneOff(reminder: ReminderSchedule, today: string): boolean {
  // Any weekday counts as repeating, as the server's own count of live reminders has it.
  if (reminder.days > 0 || repeatModeOf(reminder) !== "once" || !reminder.onDate) return false;
  if (!DATE_ONLY.test(reminder.onDate) || !DATE_ONLY.test(today)) return false;
  return reminder.onDate < today;
}

/**
 * What Calendar → Reminders lists: everything but one-time reminders whose
 * day is over (owner, 2026-12-21). Display only: nothing is deleted, and
 * GET /api/reminders still returns them.
 */
export function remindersToList<T extends ReminderSchedule>(reminders: T[], today: string): T[] {
  return reminders.filter(reminder => !isPastOneOff(reminder, today));
}

/**
 * The Day chips to offer: as many as the school's rotation has when its
 * calendar shows it (`cycle`), else 1–6, never fewer than a Day already
 * picked.
 */
export function rotationChoices(cycle: number | null | undefined, picked: number[] = []): number[] {
  const known = Number.isInteger(cycle) && (cycle as number) >= 2 ? (cycle as number) : ROTATION_DAYS;
  const length = Math.min(ROTATION_DAYS, Math.max(known, ...picked.filter(day => Number.isInteger(day) && day >= 1 && day <= ROTATION_DAYS)));
  return Array.from({ length }, (_, index) => index + 1);
}

/** The schedule part of a save: only the chosen kind is set, the others cleared. */
export function scheduleBody(mode: RepeatMode, draft: { days: number; rotationDays: number[]; onDate: string }): Required<ReminderSchedule> {
  return {
    days: mode === "repeat" ? draft.days : 0,
    onDate: mode === "once" ? draft.onDate : null,
    rotationDays: mode === "rotation" ? [...draft.rotationDays].sort((a, b) => a - b) : null,
  };
}
