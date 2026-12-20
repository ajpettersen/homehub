// Wall screen reminders: input checks and "is it on today?" logic. Kept free
// of database imports so it can be unit tested on its own.

import { isDateOnly } from "./maintenanceDates";

export const REMINDER_TITLE_MAX = 120;
/** Most reminders one household can have, however they were added. */
export const MAX_REMINDERS = 100;
/** Sunday = 1, Monday = 2, … Saturday = 64, as in `kiosk_reminders.days`. */
export const ALL_DAYS = 127;
/** School rotation days a reminder can repeat on, Day 1 to Day 6 (lib/schoolCalendar.ts ROTATION_DAYS). */
export const REMINDER_ROTATION_DAYS = 6;
/** Day 1 = 1, Day 2 = 2, Day 3 = 4 … Day 6 = 32, as in `kiosk_reminder_rotations.rotation_days`. */
export const ALL_ROTATION_DAYS = (1 << REMINDER_ROTATION_DAYS) - 1;

export interface ReminderInput {
  title: string;
  familyMemberId: number | null;
  time: string;
  /** Weekdays it repeats on (a bit mask), or 0. */
  days: number;
  /** The one date it happens on, or null. */
  onDate: string | null;
  /** School rotation days it repeats on (a bit mask, migration 0141), or 0. */
  rotationDays: number;
  enabled: boolean;
}

/** [3] → 4; [1, 4] → 9. Null for anything but whole days 1–6 (an empty list is 0). */
export function rotationMaskOf(days: unknown): number | null {
  if (!Array.isArray(days) || days.length > REMINDER_ROTATION_DAYS) return null;
  let mask = 0;
  for (const day of days) {
    if (!Number.isInteger(day) || day < 1 || day > REMINDER_ROTATION_DAYS) return null;
    mask |= 1 << (day - 1);
  }
  return mask;
}

/** 9 → [1, 4]. */
export function rotationDaysOf(mask: number): number[] {
  const days: number[] = [];
  for (let day = 1; day <= REMINDER_ROTATION_DAYS; day++) if (mask & (1 << (day - 1))) days.push(day);
  return days;
}

export type ReminderParseResult =
  | { ok: true; value: ReminderInput }
  | { ok: false; error: string };

const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

/**
 * Checks a reminder sent by the app. `current` fills in fields a PATCH
 * leaves out; a POST passes null and must send everything that matters.
 */
export function parseReminderInput(body: unknown, current: ReminderInput | null): ReminderParseResult {
  if (!body || typeof body !== "object") return { ok: false, error: "Send the reminder as JSON." };
  const input = body as Record<string, unknown>;
  const pick = <K extends keyof ReminderInput>(key: K): unknown => (key in input ? input[key] : current?.[key]);

  const rawTitle = pick("title");
  const title = typeof rawTitle === "string" ? rawTitle.trim().replace(/\s+/g, " ") : "";
  if (!title) return { ok: false, error: "Give the reminder a name." };
  if (title.length > REMINDER_TITLE_MAX) return { ok: false, error: `Keep the name under ${REMINDER_TITLE_MAX} characters.` };

  const time = pick("time");
  if (typeof time !== "string" || !TIME_PATTERN.test(time)) return { ok: false, error: "Pick a time." };

  const rawMember = pick("familyMemberId");
  let familyMemberId: number | null = null;
  if (rawMember !== null && rawMember !== undefined && rawMember !== "") {
    const id = Number(rawMember);
    if (!Number.isInteger(id) || id <= 0) return { ok: false, error: "That family member isn't valid." };
    familyMemberId = id;
  }

  const rawDays = pick("days") ?? 0;
  const days = Number(rawDays);
  if (!Number.isInteger(days) || days < 0 || days > ALL_DAYS) return { ok: false, error: "Those days aren't valid." };

  const rawDate = pick("onDate");
  const onDate = rawDate === null || rawDate === undefined || rawDate === "" ? null : rawDate;
  if (onDate !== null && !isDateOnly(onDate)) return { ok: false, error: "That date isn't valid." };

  // Rotation days come as a list of day numbers ([3], [1, 4]); null or [] is none. A stored mask fills in a PATCH.
  let rotationDays = 0;
  if ("rotationDays" in input) {
    const raw = input.rotationDays;
    const mask = raw === null || raw === undefined ? 0 : rotationMaskOf(raw);
    if (mask === null) return { ok: false, error: `Pick rotation days from Day 1 to Day ${REMINDER_ROTATION_DAYS}.` };
    rotationDays = mask;
  } else {
    rotationDays = current?.rotationDays ?? 0;
  }

  // Switching to another kind of repeat (weekdays, one date, rotation days)
  // sends just the new field, so the one that was sent wins over the stored ones.
  let finalDays = days;
  let finalDate = onDate as string | null;
  let finalRotation = rotationDays;
  if (current) {
    const sentDays = "days" in input && days > 0;
    const sentDate = "onDate" in input && finalDate !== null;
    const sentRotation = "rotationDays" in input && rotationDays > 0;
    if (sentDays || sentDate || sentRotation) {
      if (!("days" in input) && !sentDays) finalDays = 0;
      if (!("onDate" in input) && !sentDate) finalDate = null;
      if (!("rotationDays" in input) && !sentRotation) finalRotation = 0;
    }
  }
  const kinds = (finalDays > 0 ? 1 : 0) + (finalDate !== null ? 1 : 0) + (finalRotation > 0 ? 1 : 0);
  if (kinds > 1) return { ok: false, error: "Choose one: days of the week, rotation days, or one date." };
  if (kinds === 0) return { ok: false, error: "Pick the days it repeats, rotation days, or a date." };

  const rawEnabled = pick("enabled");
  if (rawEnabled !== undefined && typeof rawEnabled !== "boolean") return { ok: false, error: "On/off must be true or false." };

  return {
    ok: true,
    value: { title, familyMemberId, time, days: finalDays, onDate: finalDate, rotationDays: finalRotation, enabled: rawEnabled ?? true },
  };
}

/**
 * Whether a reminder goes off on this household-local day. `rotationDay` is
 * that day's school rotation day (1–6), or null when it isn't a school day or
 * nobody knows (lib/schoolRotation.ts rotationDaysOn): a rotation reminder
 * never goes off then.
 */
export function reminderIsOn(
  reminder: Pick<ReminderInput, "days" | "onDate" | "enabled"> & { rotationDays?: number },
  dateOnly: string,
  rotationDay: number | null = null,
): boolean {
  if (!reminder.enabled) return false;
  if (reminder.onDate !== null) return reminder.onDate === dateOnly;
  if (reminder.rotationDays) {
    return rotationDay !== null && Number.isInteger(rotationDay) && rotationDay >= 1 && rotationDay <= REMINDER_ROTATION_DAYS
      && (reminder.rotationDays & (1 << (rotationDay - 1))) !== 0;
  }
  const weekday = new Date(`${dateOnly}T00:00:00Z`).getUTCDay();
  return (reminder.days & (1 << weekday)) !== 0;
}

export type NextRotationDate =
  | { kind: "found"; daysAhead: number }
  /** No rotation day is known on any day of the week. */
  | { kind: "unknown" }
  /** Some are, but none of them is that Day (or only today's, and its time has passed). */
  | { kind: "not_this_week" };

/**
 * "Remind me I have Wings next Day 3 at 7:30" (voice, one-off): the first of
 * `week` (today first, then each following day, as rotation days or null)
 * whose rotation day is `day`, skipping today once `time` ("HH:MM") is at or
 * before `nowTime`.
 */
export function nextRotationDate(day: number, week: Array<number | null>, time: string, nowTime: string | null): NextRotationDate {
  for (let index = 0; index < week.length; index++) {
    if (week[index] !== day) continue;
    if (index === 0 && nowTime !== null && time <= nowTime) continue;
    return { kind: "found", daysAhead: index };
  }
  return week.some(found => found !== null) ? { kind: "not_this_week" } : { kind: "unknown" };
}
