import { and, asc, eq, gte, isNull, lte, ne, notInArray, or, sql, type SQL } from "drizzle-orm";
import { choresTable } from "@workspace/db";
import { CHORE_SHOW_AHEAD_DAYS } from "./choreRecurrence";
import { addMaintenanceDays } from "./maintenanceDates";

/**
 * Which chores belong on the wall screen (and in voice) on `today`, besides
 * being in the screen's properties:
 * - no due date at all (an open chore made in the app without one);
 * - due today or earlier, but not more than a day overdue (`notLongOverdue`);
 * - a one-off with a deadline still to come, so a kid can get ahead of it;
 * - a weekly, biweekly or monthly chore due within its show-ahead window
 *   (`CHORE_SHOW_AHEAD_DAYS` in lib/choreRecurrence.ts: weekly the whole week
 *   before, owner 2026-12-17: "they should see them all week"), so it can be
 *   done early. Home's Today card and "left today" still count only today's
 *   (`choreLeftToday`; the screen's `choresLeftToday`).
 *
 * The app's New Chore form used to send no due date, and the screen asked
 * only for `due_date <= today`, which is never true of a missing date: every
 * chore made in the app silently never showed. Keep missing dates in.
 *
 * "Up for grabs" postings are never ordinary chores here: the screen lists
 * them separately (lib/choreGrabs.ts), and nobody checks one off directly.
 */
export function choreOnScreenBy(today: string): SQL {
  const ahead = Object.entries(CHORE_SHOW_AHEAD_DAYS).map(([frequency, days]) =>
    and(eq(choresTable.frequency, frequency), lte(choresTable.dueDate, addMaintenanceDays(today, days)))!);
  return and(
    eq(choresTable.upForGrabs, false),
    choreStartedBy(today),
    notLongOverdue(today),
    or(
      isNull(choresTable.dueDate),
      lte(choresTable.dueDate, today),
      eq(choresTable.frequency, "once"),
      ...ahead,
    ),
  )!;
}

/**
 * Overdue chores fall off the wall screen after a day (owner, 2026-12-17):
 * one due Friday shows as overdue on Saturday and is gone on Sunday. Missed
 * repeating ones have moved on to their next date by then
 * (`missedChoreNextDue`); a one-off stays in the app, marked overdue, for a
 * parent to reschedule or delete. Daily (and custom) chores are never
 * overdue, so an old due date on one never hides it.
 */
export function notLongOverdue(today: string): SQL {
  return or(
    isNull(choresTable.dueDate),
    gte(choresTable.dueDate, addMaintenanceDays(today, -1)),
    notInArray(choresTable.frequency, ["once", ...Object.keys(CHORE_SHOW_AHEAD_DAYS)]),
  )!;
}

/**
 * "Chores left today", the one count the app's Home and the wall screen's
 * Home both show: open chores due today or earlier, or with no date (a
 * repeating chore made without one is still today's job). Not a chore
 * already done and waiting for a parent's approval, not an up-for-grabs
 * posting, and not a one-off whose deadline is still to come (the Kids tab
 * lists those so a kid can get ahead, but they aren't today's), nor a
 * weekly chore due later this week, nor one more than a day overdue. Callers add
 * their own scope and `completed_at IS NULL`.
 */
export function choreLeftToday(today: string): SQL {
  return and(
    eq(choresTable.upForGrabs, false),
    ne(choresTable.status, "pending"),
    choreStartedBy(today),
    notLongOverdue(today),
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

/**
 * The screen's order: today's and overdue chores (soonest first), then ones
 * with no date (today's jobs too), then ones due later (a weekly chore due
 * Friday, a one-off's deadline), soonest first. So SCREEN_CHORE_LIMIT cuts
 * the later ones first, never today's.
 */
export function screenChoreOrder(today: string): SQL[] {
  return [
    sql`CASE WHEN ${choresTable.dueDate} IS NULL THEN 1 WHEN ${choresTable.dueDate} <= ${today} THEN 0 ELSE 2 END`,
    sql`${choresTable.dueDate} ASC NULLS LAST`,
    asc(choresTable.id),
  ];
}

/** How many open chores the screen loads at most. */
export const SCREEN_CHORE_LIMIT = 60;
