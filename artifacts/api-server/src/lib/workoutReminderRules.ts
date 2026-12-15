// The "mark your workout" reminder's rules, kept pure for test:workout-health.

/** 05:00 to 22:59, household local time. Matches migration 0114's check. */
export const REMIND_AT_PATTERN = /^(?:0[5-9]|1\d|2[0-2]):[0-5]\d$/;
export const DEFAULT_REMIND_AT = "19:00";
/** Never send after this (a server that was down all evening doesn't wake anyone). */
export const REMINDER_LAST_SEND = "23:30";
/** How far ahead "Pushed" may move a workout. */
export const PUSH_MAX_DAYS = 14;

export type WorkoutAnswer = "done" | "skipped" | "pushed";
export const WORKOUT_ANSWERS: readonly WorkoutAnswer[] = ["done", "skipped", "pushed"];

export function isWorkoutAnswer(value: unknown): value is WorkoutAnswer {
  return typeof value === "string" && (WORKOUT_ANSWERS as readonly string[]).includes(value);
}

/** Whether a reminder set for `remindAt` is due at local `time` (HH:MM). */
export function reminderDue(time: string, remindAt: string): boolean {
  return time >= remindAt && time < REMINDER_LAST_SEND;
}

/** The push's text: short, and only the workout's own title. */
export function reminderBody(title: string): string {
  const clean = title.replace(/\s+/g, " ").trim();
  const short = clean.length > 60 ? `${clean.slice(0, 59).trimEnd()}…` : clean;
  return short ? `${short}: done, skipped or pushed to another day?` : "Did you do today's workout?";
}

/**
 * The day a "Pushed" workout moves to: `wanted` if it's a real date from
 * today to PUSH_MAX_DAYS ahead and not the day it's already on, else null.
 * Without `wanted`, tomorrow.
 */
export function pushedDate(today: string, currentDate: string | null, wanted?: unknown): string | null {
  const tomorrow = shiftDate(today, 1);
  let target: string;
  if (wanted === undefined || wanted === null || wanted === "") {
    target = tomorrow;
  } else {
    if (typeof wanted !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(wanted)) return null;
    const parsed = new Date(`${wanted}T12:00:00Z`);
    if (Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== wanted) return null;
    target = wanted;
  }
  if (target < today || target > shiftDate(today, PUSH_MAX_DAYS)) return null;
  if (target === currentDate) return null;
  return target;
}

function shiftDate(date: string, days: number): string {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}
