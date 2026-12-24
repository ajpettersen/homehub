// The gym screen's list of today's workouts (routes/kioskWorkout.ts): what
// Harper or the app dated today for the screen's people, in this order. The
// screen keeps no times or schedule of its own.

/** A workout's time of day as "HH:MM" (Harper and the app write it), else null. */
export function workoutClock(value: string | null | undefined): string | null {
  const match = typeof value === "string" ? /^([01]\d|2[0-3]):([0-5]\d)/.exec(value.trim()) : null;
  return match ? `${match[1]}:${match[2]}` : null;
}

/**
 * The order the screen lists a day's workouts in (AJ, 2026-12-23: Harper
 * sets the times): those with a time of day by that time, then those without
 * one as they were added.
 */
export function workoutScreenOrder<T extends { id: number; createdAt: Date; scheduledTime: string | null }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => {
    const at = workoutClock(a.scheduledTime), bt = workoutClock(b.scheduledTime);
    if (at && bt && at !== bt) return at < bt ? -1 : 1;
    if (!at !== !bt) return at ? -1 : 1;
    return a.createdAt.getTime() - b.createdAt.getTime() || a.id - b.id;
  });
}
