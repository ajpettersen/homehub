// Home check reminders: the stored time frame per home, and which homes are
// due (lib/homeCheckReminderRules.ts has the rule). Parents set it on the
// home's Home check card; Home shows a row and parents' phones get one alert
// when a home comes due (lib/parentAlerts.ts). Signed-in app only: never the
// wall screen or voice. Before migration 0136 no home has a reminder.
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, homeCheckRemindersTable, homeChecksTable, propertiesTable } from "@workspace/db";
import { isMissingTable } from "./dbErrors";
import { findProperty, HomeCheckError, migrated, type CheckScope } from "./homeCheckBase";
import { isRemindEvery, reminderState, type RemindEvery, type ReminderState } from "./homeCheckReminderRules";
import { localDay } from "./parentAlertRules";

interface ReminderRow {
  propertyId: number;
  householdId: number;
  name: string;
  every: number;
  createdAt: Date;
  /** When the home's newest finished check finished. */
  lastDone: Date | null;
}

function reminderRows(where: ReturnType<typeof and>): Promise<ReminderRow[]> {
  return db.select({
    propertyId: homeCheckRemindersTable.propertyId,
    householdId: homeCheckRemindersTable.householdId,
    name: propertiesTable.name,
    every: homeCheckRemindersTable.everyMonths,
    createdAt: homeCheckRemindersTable.createdAt,
    lastDone: sql<Date | null>`(SELECT max(${homeChecksTable.finishedAt}) FROM ${homeChecksTable}
      WHERE ${homeChecksTable.propertyId} = ${homeCheckRemindersTable.propertyId}
        AND ${homeChecksTable.householdId} = ${homeCheckRemindersTable.householdId}
        AND ${homeChecksTable.status} = 'done')`.mapWith(homeChecksTable.finishedAt),
  }).from(homeCheckRemindersTable)
    .innerJoin(propertiesTable, and(
      eq(propertiesTable.id, homeCheckRemindersTable.propertyId),
      eq(propertiesTable.householdId, homeCheckRemindersTable.householdId),
    ))
    .where(where);
}

/** The count starts at the last finished check, else the day the reminder was set, on the given clock. */
function stateOf(row: ReminderRow, zone: string, now: Date): ReminderState {
  if (!isRemindEvery(row.every)) return { dueDay: null, nextDay: null, showing: false };
  return reminderState(localDay(row.lastDone ?? row.createdAt, zone), row.every, localDay(now, zone));
}

export interface HomeReminderView extends ReminderState {
  /** False until migration 0136 is applied: the card shows no picker. */
  available: boolean;
  every: RemindEvery | null;
}

const NONE: ReminderState = { dueDay: null, nextDay: null, showing: false };

/** A home's reminder, for its Home check card. */
export async function homeReminderView(home: { id: number; householdId: number }, zone: string, now = new Date()): Promise<HomeReminderView> {
  try {
    const [row] = await reminderRows(and(eq(homeCheckRemindersTable.propertyId, home.id), eq(homeCheckRemindersTable.householdId, home.householdId)));
    if (!row || !isRemindEvery(row.every)) return { available: true, every: null, ...NONE };
    return { available: true, every: row.every, ...stateOf(row, zone, now) };
  } catch (err) {
    if (isMissingTable(err)) return { available: false, every: null, ...NONE };
    throw err;
  }
}

/** Set a home's time frame (1, 3, 6 or 12 months), or null for never. */
export async function saveHomeReminder(scope: CheckScope, propertyId: number, every: unknown, zone: string): Promise<HomeReminderView> {
  if (every !== null && !isRemindEvery(every)) throw new HomeCheckError(400, "Pick every month, 3 months, 6 months, a year, or never.");
  const home = await findProperty(scope, propertyId);
  if (every === null) {
    await migrated(db.delete(homeCheckRemindersTable)
      .where(and(eq(homeCheckRemindersTable.propertyId, home.id), eq(homeCheckRemindersTable.householdId, scope.householdId))));
  } else {
    // created_at stays as first set: changing the time frame doesn't restart the count.
    await migrated(db.insert(homeCheckRemindersTable)
      .values({ propertyId: home.id, householdId: scope.householdId, everyMonths: every, setBy: scope.clerkId })
      .onConflictDoUpdate({
        target: homeCheckRemindersTable.propertyId,
        set: { everyMonths: every, setBy: scope.clerkId, updatedAt: new Date() },
        setWhere: eq(homeCheckRemindersTable.householdId, scope.householdId),
      }));
  }
  return homeReminderView({ id: home.id, householdId: scope.householdId }, zone);
}

export interface DueHomeCheck {
  householdId: number;
  propertyId: number;
  name: string;
  /** The day it came due (within the last two weeks). */
  dueDay: string;
}

/**
 * Homes whose check came due in the last two weeks and hasn't been done
 * since, each on its household's clock. `propertyIds` narrows it to the
 * homes an account may see. Before 0136: none.
 */
export async function dueHomeChecks(householdIds: number[], zoneOf: (householdId: number) => string, now = new Date(), propertyIds?: number[]): Promise<DueHomeCheck[]> {
  if (householdIds.length === 0 || propertyIds?.length === 0) return [];
  try {
    const rows = await reminderRows(and(
      inArray(homeCheckRemindersTable.householdId, householdIds),
      propertyIds ? inArray(homeCheckRemindersTable.propertyId, propertyIds) : undefined,
    ));
    return rows.flatMap(row => {
      const state = stateOf(row, zoneOf(row.householdId), now);
      return state.showing && state.dueDay
        ? [{ householdId: row.householdId, propertyId: row.propertyId, name: row.name, dueDay: state.dueDay }]
        : [];
    }).sort((a, b) => a.dueDay.localeCompare(b.dueDay) || a.propertyId - b.propertyId);
  } catch (err) {
    if (isMissingTable(err)) return [];
    throw err;
  }
}
