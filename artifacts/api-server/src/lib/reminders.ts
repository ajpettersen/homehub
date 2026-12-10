// Wall screen reminders: input checks and "is it on today?" logic. Kept free
// of database imports so it can be unit tested on its own.

import { isDateOnly } from "./maintenanceDates";

export const REMINDER_TITLE_MAX = 120;
/** Most reminders one household can have, however they were added. */
export const MAX_REMINDERS = 100;
/** Sunday = 1, Monday = 2, … Saturday = 64, as in `kiosk_reminders.days`. */
export const ALL_DAYS = 127;

export interface ReminderInput {
  title: string;
  familyMemberId: number | null;
  time: string;
  days: number;
  onDate: string | null;
  enabled: boolean;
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

  // Switching a one-off reminder to repeating (or back) sends just the new
  // field, so the one that was sent wins over the stored one.
  let finalDays = days;
  let finalDate = onDate as string | null;
  if (current && "days" in input && !("onDate" in input) && days > 0) finalDate = null;
  if (current && "onDate" in input && !("days" in input) && finalDate !== null) finalDays = 0;
  if (finalDays > 0 && finalDate !== null) return { ok: false, error: "Choose repeating days or one date, not both." };
  if (finalDays === 0 && finalDate === null) return { ok: false, error: "Pick the days it repeats, or a date." };

  const rawEnabled = pick("enabled");
  if (rawEnabled !== undefined && typeof rawEnabled !== "boolean") return { ok: false, error: "On/off must be true or false." };

  return {
    ok: true,
    value: { title, familyMemberId, time, days: finalDays, onDate: finalDate, enabled: rawEnabled ?? true },
  };
}

/** Whether a reminder goes off on this household-local day. */
export function reminderIsOn(reminder: Pick<ReminderInput, "days" | "onDate" | "enabled">, dateOnly: string): boolean {
  if (!reminder.enabled) return false;
  if (reminder.onDate !== null) return reminder.onDate === dateOnly;
  const weekday = new Date(`${dateOnly}T00:00:00Z`).getUTCDay();
  return (reminder.days & (1 << weekday)) !== 0;
}
