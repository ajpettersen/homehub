/**
 * Home → "For you": "Not today" on a "Needs a look" item (routes/homeSnoozes.ts,
 * migration 0123). Those items leave by themselves once they're dealt with
 * (a kid's ask answered, a thermostat back in range), so Home offers no
 * "done" for them, only hiding one until the end of the person's day. Pure,
 * so test/home-snoozes.test.ts runs it without a database.
 */

/** Home rows that aren't activity items, by name (pages/Dashboard.tsx). */
export const NAMED_HOME_ROWS = ["maintenance-overdue"] as const;

/** At most this many hidden at once per person; the oldest go first. */
export const MAX_SNOOZES = 60;
/** The end of anyone's day is never further away than this. */
export const MAX_SNOOZE_MS = 36 * 60 * 60 * 1000;

/** "activity:42" (an activity item), "home-check-due:7" (a home due for its check) or a named Home row. */
export function isSnoozeKey(value: unknown): value is string {
  if (typeof value !== "string") return false;
  if ((NAMED_HOME_ROWS as readonly string[]).includes(value)) return true;
  // "home-check-due:7": a home whose photo check-up came due (lib/homeCheckReminders.ts).
  return /^(?:activity|home-check-due):[1-9]\d{0,9}$/.test(value);
}

/**
 * When the item comes back: the time the screen sent (its local midnight),
 * if that's in the future and no more than 36 hours away; else null.
 */
export function snoozeUntil(value: unknown, now = new Date()): Date | null {
  if (typeof value !== "string" || value.length > 40) return null;
  const until = new Date(value);
  const ms = until.getTime();
  if (!Number.isFinite(ms)) return null;
  if (ms <= now.getTime() || ms - now.getTime() > MAX_SNOOZE_MS) return null;
  return until;
}

/** Home's own rows a read can archive (`read: true`): the named rows and a home due for its check, never an activity item (those are read in /activity). */
export function isReadableHomeRow(value: unknown): value is string {
  if (typeof value !== "string") return false;
  return (NAMED_HOME_ROWS as readonly string[]).includes(value) || /^home-check-due:[1-9]\d{0,9}$/.test(value);
}
