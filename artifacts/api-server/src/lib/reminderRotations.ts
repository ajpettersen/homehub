// Reminders that repeat on school rotation days ("Wings" every Day 3; the
// owner, 2026-12-20). The rotation days live in their own table,
// kiosk_reminder_rotations (migration 0141), keyed by the reminder, so every
// read and insert of kiosk_reminders works the same whether or not 0141 has
// been applied. Before it is, nothing is a rotation reminder: reads come back
// empty and saving one throws RotationRemindersNeedMigration (a 503).
//
// Whether a rotation reminder is on a date is lib/reminders.ts reminderIsOn,
// with that date's rotation day from lib/schoolRotation.ts rotationDaysOn.
import { db, kioskReminderRotationsTable } from "@workspace/db";
import { and, eq } from "drizzle-orm";
import { isMissingTable } from "./dbErrors";

type Db = typeof db;
type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type Executor = Db | Tx;

export class RotationRemindersNeedMigration extends Error {
  constructor() {
    super("Migration 0141 hasn't been applied");
    this.name = "RotationRemindersNeedMigration";
  }
}

export const ROTATION_NOT_READY = "Rotation-day reminders aren't switched on yet (the database needs an update).";

/** The household's rotation reminders: reminder id → rotation days mask. Empty before 0141. */
export async function loadReminderRotations(householdId: number, ex: Executor = db): Promise<Map<number, number>> {
  try {
    const rows = await ex.select({ reminderId: kioskReminderRotationsTable.reminderId, rotationDays: kioskReminderRotationsTable.rotationDays })
      .from(kioskReminderRotationsTable)
      .where(eq(kioskReminderRotationsTable.householdId, householdId));
    return new Map(rows.map(row => [row.reminderId, row.rotationDays]));
  } catch (err) {
    if (isMissingTable(err)) return new Map();
    throw err;
  }
}

/** Whether migration 0141 is applied, for the app's form (it offers "Rotation day" only then). */
export async function rotationRemindersReady(ex: Executor = db): Promise<boolean> {
  try {
    await ex.select({ id: kioskReminderRotationsTable.reminderId }).from(kioskReminderRotationsTable).limit(0);
    return true;
  } catch (err) {
    if (isMissingTable(err)) return false;
    throw err;
  }
}

/**
 * One reminder's rotation days (0 for none) inside the caller's transaction,
 * or null before 0141. Read in a savepoint, so a missing table doesn't abort
 * the caller's transaction. The caller holds the reminder's row lock, which
 * every writer of its rotation row takes first (an edit locks it, a delete
 * cascades from it, and a new reminder's row is the caller's own).
 */
export async function reminderRotationIn(tx: Tx, householdId: number, reminderId: number): Promise<number | null> {
  try {
    return await tx.transaction(async savepoint => {
      const [row] = await savepoint.select({ rotationDays: kioskReminderRotationsTable.rotationDays })
        .from(kioskReminderRotationsTable)
        .where(and(eq(kioskReminderRotationsTable.reminderId, reminderId), eq(kioskReminderRotationsTable.householdId, householdId)));
      return row?.rotationDays ?? 0;
    });
  } catch (err) {
    if (isMissingTable(err)) return null;
    throw err;
  }
}

/**
 * Sets a reminder's rotation days (mask > 0) or makes it an ordinary one again
 * (0, a no-op when it had none), inside the caller's transaction, so the
 * reminder and its days change together. Throws RotationRemindersNeedMigration
 * before 0141 (callers only clear once reminderRotationIn found the table).
 */
export async function saveReminderRotation(tx: Executor, householdId: number, reminderId: number, mask: number): Promise<void> {
  try {
    if (mask > 0) {
      await tx.insert(kioskReminderRotationsTable)
        .values({ reminderId, householdId, rotationDays: mask })
        .onConflictDoUpdate({ target: kioskReminderRotationsTable.reminderId, set: { rotationDays: mask } });
    } else {
      await tx.delete(kioskReminderRotationsTable)
        .where(and(eq(kioskReminderRotationsTable.reminderId, reminderId), eq(kioskReminderRotationsTable.householdId, householdId)));
    }
  } catch (err) {
    if (isMissingTable(err)) throw new RotationRemindersNeedMigration();
    throw err;
  }
}
