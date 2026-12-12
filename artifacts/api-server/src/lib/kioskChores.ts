import { and, asc, eq, isNull, lte, or, sql, type SQL } from "drizzle-orm";
import { choresTable } from "@workspace/db";

/**
 * Which chores belong on the wall screen (and in voice) on `today`, besides
 * being in the screen's properties: no due date at all (an open chore made in
 * the app without one), due today or earlier, or a one-off with a deadline
 * still to come, so a kid can get ahead of it. A recurring chore whose next
 * occurrence is later stays off until it's due.
 *
 * The app's New Chore form used to send no due date, and the screen asked
 * only for `due_date <= today`, which is never true of a missing date: every
 * chore made in the app silently never showed. Keep missing dates in.
 *
 * "Up for grabs" postings are never ordinary chores here: the screen lists
 * them separately (lib/choreGrabs.ts), and nobody checks one off directly.
 */
export function choreOnScreenBy(today: string): SQL {
  return and(
    eq(choresTable.upForGrabs, false),
    or(
      isNull(choresTable.dueDate),
      lte(choresTable.dueDate, today),
      eq(choresTable.frequency, "once"),
    ),
  )!;
}

/** Soonest due first; chores with no date after the dated ones. */
export const SCREEN_CHORE_ORDER = [sql`${choresTable.dueDate} ASC NULLS LAST`, asc(choresTable.id)];

/** How many open chores the screen loads at most. */
export const SCREEN_CHORE_LIMIT = 60;
