// Storage and the wall screen's lookup for the school rotation day; the rules are in lib/schoolRotationRules.ts.
import { db, kioskSchoolRotationTable } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import { ROTATION_AHEAD_DAYS, ROTATION_DAYS, ROTATION_PAST_DAYS, type RotationDay } from "./schoolCalendar";
import { addMaintenanceDays } from "./maintenanceDates";
import { anchorShouldMove, offDaysOf, rotationCycle, rotationFor, rotationOnSchoolDay, type RotationAnchor } from "./schoolRotationRules";

export * from "./schoolRotationRules";

// ---------------------------------------------------------------------------
// Storage

/** The household's anchor, or null (none set, or before migration 0129). */
export async function getRotationAnchor(householdId: number): Promise<RotationAnchor | null> {
  try {
    const [row] = await db.select().from(kioskSchoolRotationTable).where(eq(kioskSchoolRotationTable.householdId, householdId)).limit(1);
    return row ? { date: row.anchorDate, day: row.anchorDay } : null;
  } catch (err) {
    if ((err as { code?: string })?.code === "42P01" || (err as { cause?: { code?: string } })?.cause?.code === "42P01") return null;
    throw err;
  }
}

/** Sets (or, with null, clears) the anchor. Throws a 42P01 before migration 0129. */
export async function saveRotationAnchor(householdId: number, anchor: RotationAnchor | null): Promise<void> {
  if (!anchor) {
    await db.delete(kioskSchoolRotationTable).where(eq(kioskSchoolRotationTable.householdId, householdId));
    return;
  }
  await db.insert(kioskSchoolRotationTable).values({ householdId, anchorDate: anchor.date, anchorDay: anchor.day })
    .onConflictDoUpdate({ target: kioskSchoolRotationTable.householdId, set: { anchorDate: anchor.date, anchorDay: anchor.day, updatedAt: sql`now()` } });
}

/** Moves an old anchor forward to today's counted day, only if the row still holds the anchor that was read. */
export async function moveRotationAnchor(householdId: number, from: RotationAnchor, to: RotationAnchor): Promise<void> {
  await db.update(kioskSchoolRotationTable).set({ anchorDate: to.date, anchorDay: to.day, updatedAt: sql`now()` })
    .where(sql`${kioskSchoolRotationTable.householdId} = ${householdId} AND ${kioskSchoolRotationTable.anchorDate} = ${from.date} AND ${kioskSchoolRotationTable.anchorDay} = ${from.day}`);
}

/**
 * Today's rotation day for the wall screen summary: the calendar's (already read, `calendar`), else the anchor's
 * count over the school calendars' days off between the anchor and today (read from memory or the stored copy;
 * never waits on a fetch). Moves an old anchor forward in the background. Null when there's nothing to go on.
 */
export async function screenRotationDay(householdId: number, timeZone: string, today: string, calendar: RotationDay[]): Promise<number | null> {
  const named = calendar.find(entry => entry.date === today);
  if (named) return named.day;
  const anchor = await getRotationAnchor(householdId);
  if (!anchor) return null;
  const from = anchor.date < today ? anchor.date : today;
  const to = anchor.date < today ? today : anchor.date;
  const { loadSchoolCalendar } = await import("./schoolCalendars");
  const { days } = await loadSchoolCalendar(householdId, timeZone, from, to, 0);
  const found = rotationFor(today, { calendar: [], anchor, offDays: offDaysOf(days) });
  if (found && anchorShouldMove(anchor, today)) {
    void moveRotationAnchor(householdId, anchor, { date: today, day: found.day })
      .catch(err => console.error("Couldn't move the rotation anchor", (err as { code?: string })?.code ?? (err as Error)?.name));
  }
  return found?.day ?? null;
}

/**
 * The rotation day on each of `dates` (household-local), for reminders that repeat on rotation days
 * (lib/reminders.ts reminderIsOn) and voice's "next Day 3": only school days have one (weekdays the school
 * calendars don't mark off); the calendar's "Day N", else the anchor's count; null when unknown. Reads the
 * school calendars from memory or their stored copy (never waits on a fetch) and never moves the anchor.
 */
export async function rotationDaysOn(householdId: number, timeZone: string, dates: string[]): Promise<Map<string, number | null>> {
  const out = new Map<string, number | null>();
  if (dates.length === 0) return out;
  const sorted = [...dates].sort();
  const anchor = await getRotationAnchor(householdId);
  const from = anchor && anchor.date < sorted[0] ? anchor.date : sorted[0];
  const to = anchor && anchor.date > sorted[sorted.length - 1] ? anchor.date : sorted[sorted.length - 1];
  const { loadSchoolCalendar } = await import("./schoolCalendars");
  const { days, rotation } = await loadSchoolCalendar(householdId, timeZone, from, to, 0);
  const input = { calendar: rotation, anchor, offDays: offDaysOf(days) };
  for (const date of dates) out.set(date, rotationOnSchoolDay(date, input));
  return out;
}

/**
 * For the app's reminder form: whether HomeHub knows the rotation day at all (a parent's anchor, or a school
 * calendar with "Day N" events in the weeks around today), and how many days the school's rotation has when a
 * calendar shows it (the highest Day it names, once it names enough days to have gone round), else 6.
 */
export async function rotationKnown(householdId: number, timeZone: string, today: string): Promise<{ known: boolean; cycle: number }> {
  const anchor = await getRotationAnchor(householdId);
  const { loadSchoolCalendar } = await import("./schoolCalendars");
  const { rotation } = await loadSchoolCalendar(householdId, timeZone, addMaintenanceDays(today, -ROTATION_PAST_DAYS), addMaintenanceDays(today, ROTATION_AHEAD_DAYS), 0);
  return { known: anchor !== null || rotation.length > 0, cycle: rotationCycle(rotation, ROTATION_DAYS) };
}
