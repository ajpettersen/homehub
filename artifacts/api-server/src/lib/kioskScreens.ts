import { randomBytes } from "node:crypto";
import { and, asc, count, eq } from "drizzle-orm";
import { db, kioskScreensTable } from "@workspace/db";
import type { KioskRole, KioskScreen } from "./kioskAccess";

// Paired screens and their roles (migration 0106). Settings → Wall screen →
// Screens names them and picks each one's role. Until 0106 is applied every
// screen is paired the old way (no id) and is the home screen.

export const KIOSK_ROLES: readonly KioskRole[] = ["home", "workout"];
export const MAX_SCREENS_PER_HOUSEHOLD = 10;
export const MAX_SCREEN_MEMBERS = 6;
export const SCREEN_NAME_MAX = 40;

export class KioskScreensNeedMigration extends Error {}
export class TooManyScreens extends Error {}

function missingTable(err: unknown): boolean {
  const code = (err as { code?: string; cause?: { code?: string } })?.code
    ?? (err as { cause?: { code?: string } })?.cause?.code;
  return code === "42P01";
}

function toScreen(row: typeof kioskScreensTable.$inferSelect): KioskScreen {
  return {
    id: row.id,
    name: row.name,
    role: row.role === "workout" ? "workout" : "home",
    memberIds: row.memberIds ?? [],
  };
}

// "Seen" is written at most every 5 minutes per screen, not on every poll.
const SEEN_EVERY_MS = 5 * 60_000;
const lastSeenWrites = new Map<string, number>();

/** The screen for a pairing cookie's id, only within this household. Null when removed. */
export async function findKioskScreen(screenId: string, householdId: number): Promise<KioskScreen | null> {
  let row: typeof kioskScreensTable.$inferSelect | undefined;
  try {
    [row] = await db.select().from(kioskScreensTable)
      .where(and(eq(kioskScreensTable.id, screenId), eq(kioskScreensTable.householdId, householdId))).limit(1);
  } catch (err) {
    // A cookie with an id can only come from a database that had the table.
    if (missingTable(err)) return null;
    throw err;
  }
  if (!row) return null;
  const now = Date.now();
  if (now - (lastSeenWrites.get(row.id) ?? 0) > SEEN_EVERY_MS) {
    lastSeenWrites.set(row.id, now);
    void db.update(kioskScreensTable).set({ lastSeenAt: new Date(now) })
      .where(eq(kioskScreensTable.id, row.id)).catch(() => undefined);
  }
  return toScreen(row);
}

/**
 * A new screen row (role "home") for a fresh pairing, or null before 0106 is
 * applied (the screen is then paired the old way). Throws TooManyScreens at
 * the cap.
 */
export async function createKioskScreen(householdId: number, fixedId?: string): Promise<KioskScreen | null> {
  try {
    // A fixed id (an old cookie's upgrade) is the same row however often it's asked for.
    if (fixedId) {
      const existing = await findKioskScreen(fixedId, householdId);
      if (existing) return existing;
    }
    const [{ total }] = await db.select({ total: count() }).from(kioskScreensTable)
      .where(eq(kioskScreensTable.householdId, householdId));
    if (total >= MAX_SCREENS_PER_HOUSEHOLD) throw new TooManyScreens();
    const [row] = await db.insert(kioskScreensTable).values({
      id: fixedId ?? randomBytes(18).toString("base64url"),
      householdId,
      name: total === 0 ? "Wall screen" : `Screen ${total + 1}`,
      role: "home",
      lastSeenAt: new Date(),
    }).onConflictDoNothing().returning();
    if (!row) {
      // Two requests raced on the same fixed id: the other one made it.
      const existing = fixedId ? await findKioskScreen(fixedId, householdId) : null;
      if (!existing) throw new Error("Screen id taken");
      return existing;
    }
    return toScreen(row);
  } catch (err) {
    if (missingTable(err)) return null;
    throw err;
  }
}

export interface KioskScreenListItem extends KioskScreen {
  createdAt: string;
  lastSeenAt: string | null;
}

export async function listKioskScreens(householdId: number): Promise<KioskScreenListItem[]> {
  try {
    const rows = await db.select().from(kioskScreensTable)
      .where(eq(kioskScreensTable.householdId, householdId))
      .orderBy(asc(kioskScreensTable.createdAt));
    return rows.map(row => ({
      ...toScreen(row),
      createdAt: row.createdAt.toISOString(),
      lastSeenAt: row.lastSeenAt?.toISOString() ?? null,
    }));
  } catch (err) {
    if (missingTable(err)) throw new KioskScreensNeedMigration();
    throw err;
  }
}

export async function updateKioskScreen(
  householdId: number,
  screenId: string,
  changes: { name?: string; role?: KioskRole; memberIds?: number[] },
): Promise<boolean> {
  try {
    const rows = await db.update(kioskScreensTable).set(changes)
      .where(and(eq(kioskScreensTable.id, screenId), eq(kioskScreensTable.householdId, householdId)))
      .returning({ id: kioskScreensTable.id });
    return rows.length > 0;
  } catch (err) {
    if (missingTable(err)) throw new KioskScreensNeedMigration();
    throw err;
  }
}

/** Removing a screen un-pairs it: its cookie's id no longer finds a row. */
export async function deleteKioskScreen(householdId: number, screenId: string): Promise<boolean> {
  try {
    const rows = await db.delete(kioskScreensTable)
      .where(and(eq(kioskScreensTable.id, screenId), eq(kioskScreensTable.householdId, householdId)))
      .returning({ id: kioskScreensTable.id });
    return rows.length > 0;
  } catch (err) {
    if (missingTable(err)) throw new KioskScreensNeedMigration();
    throw err;
  }
}
