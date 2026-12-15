import { and, asc, eq, isNull, lte, ne, or, sql, type SQL } from "drizzle-orm";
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
    choreStartedBy(today),
    or(
      isNull(choresTable.dueDate),
      lte(choresTable.dueDate, today),
      eq(choresTable.frequency, "once"),
    ),
  )!;
}

/**
 * "Chores left today", the one count the app's Home and the wall screen's
 * Home both show: open chores due today or earlier, or with no date (a
 * repeating chore made without one is still today's job). Not a chore
 * already done and waiting for a parent's approval, not an up-for-grabs
 * posting, and not a one-off whose deadline is still to come (the Kids tab
 * lists those so a kid can get ahead, but they aren't today's). Callers add
 * their own scope and `completed_at IS NULL`.
 */
export function choreLeftToday(today: string): SQL {
  return and(
    eq(choresTable.upForGrabs, false),
    ne(choresTable.status, "pending"),
    choreStartedBy(today),
    or(isNull(choresTable.dueDate), lte(choresTable.dueDate, today)),
  )!;
}

/**
 * A chore with a start date (migration 0126) doesn't exist yet for the wall
 * screen, voice or "left today" until that day: no start date means started.
 * markChoreComplete refuses it the same way (`choreNotStartedYet`).
 */
export function choreStartedBy(today: string): SQL {
  return or(isNull(choresTable.startDate), lte(choresTable.startDate, today))!;
}

/** Whether a chore's start date is still to come on `today` (both "YYYY-MM-DD"). */
export function choreNotStartedYet(chore: { startDate: string | null }, today: string): boolean {
  return chore.startDate != null && chore.startDate > today;
}

/** Soonest due first; chores with no date after the dated ones. */
export const SCREEN_CHORE_ORDER = [sql`${choresTable.dueDate} ASC NULLS LAST`, asc(choresTable.id)];

/** How many open chores the screen loads at most. */
export const SCREEN_CHORE_LIMIT = 60;
