// The days GET /api/gym-kid-workouts/progress may ask for. Apart from the database, so the docs can say the limit.
import { addMaintenanceDays } from "./maintenanceDates";

const realDate = (value: string) => /^\d{4}-\d{2}-\d{2}$/.test(value)
  && !Number.isNaN(Date.parse(`${value}T12:00:00Z`)) && new Date(`${value}T12:00:00Z`).toISOString().slice(0, 10) === value;

/** Most days one request may ask for. */
export const PROGRESS_DAYS_MAX = 92;
const PROGRESS_DAYS_DEFAULT = 7;

export interface ProgressRange { from: string; to: string }

/** `from` and `to` (YYYY-MM-DD, both included); `to` is today when left out, `from` a week up to it. */
export function parseProgressRange(query: Record<string, unknown>, today: string): { ok: true; value: ProgressRange } | { ok: false; error: string } {
  for (const key of ["from", "to"]) {
    if (query[key] !== undefined && (typeof query[key] !== "string" || !realDate(query[key]))) return { ok: false, error: `${key}: a real date as YYYY-MM-DD` };
  }
  const to = (query.to as string | undefined) ?? today;
  const from = (query.from as string | undefined) ?? addMaintenanceDays(to, 1 - PROGRESS_DAYS_DEFAULT);
  if (from > to) return { ok: false, error: "from has to be on or before to" };
  if (from < addMaintenanceDays(to, 1 - PROGRESS_DAYS_MAX)) return { ok: false, error: `Ask for up to ${PROGRESS_DAYS_MAX} days at a time` };
  return { ok: true, value: { from, to } };
}
