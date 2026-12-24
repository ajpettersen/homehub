import { randomBytes } from "node:crypto";
import { and, asc, count, eq, gt, isNull, lt, isNotNull, or, sql } from "drizzle-orm";
import { db, kioskScreensTable } from "@workspace/db";
import type { KioskRole, KioskScreen } from "./kioskAccess";
import { nextScreenName } from "./kioskScreenNames";

// Paired screens and their roles (migration 0106). Settings → Wall screen →
// Screens names them and picks each one's role. Until 0106 is applied every
// screen is paired the old way (no id) and is the home screen.

export const KIOSK_ROLES: readonly KioskRole[] = ["home", "workout"];
export const MAX_SCREENS_PER_HOUSEHOLD = 10;
export const MAX_SCREEN_MEMBERS = 6;
export const SCREEN_NAME_MAX = 40;

export class KioskScreensNeedMigration extends Error {}
export class TooManyScreens extends Error {}
/** The screen was removed in Settings; it stays removed. */
export class ScreenRemoved extends Error {}

// A screen nobody has seen for this long doesn't count toward the cap (a
// reinstalled app or a re-keyed screen leaves its old row behind).
const STALE_AFTER_MS = 30 * 24 * 60 * 60_000;
// Removed rows are kept until every cookie that could name them has expired.
const FORGET_REMOVED_AFTER_MS = 400 * 24 * 60 * 60_000;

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

/** The screen for a pairing cookie's id, only within this household. Null when removed or unknown. */
export async function findKioskScreen(screenId: string, householdId: number): Promise<KioskScreen | null> {
  const found = await lookUpKioskScreen(screenId, householdId);
  return found === "removed" ? null : found;
}

/** Like findKioskScreen, but tells a removed screen from one that never existed. */
export async function lookUpKioskScreen(screenId: string, householdId: number): Promise<KioskScreen | "removed" | null> {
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
  if (row.removedAt) return "removed";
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
      const existing = await lookUpKioskScreen(fixedId, householdId);
      if (existing === "removed") throw new ScreenRemoved();
      if (existing) return existing;
    }
    const now = Date.now();
    void db.delete(kioskScreensTable).where(and(
      eq(kioskScreensTable.householdId, householdId),
      isNotNull(kioskScreensTable.removedAt),
      lt(kioskScreensTable.removedAt, new Date(now - FORGET_REMOVED_AFTER_MS)),
    )).catch(() => undefined);
    const staleBefore = new Date(now - STALE_AFTER_MS);
    const [{ total }] = await db.select({ total: count() }).from(kioskScreensTable)
      .where(and(
        eq(kioskScreensTable.householdId, householdId),
        isNull(kioskScreensTable.removedAt),
        or(gt(kioskScreensTable.lastSeenAt, staleBefore), gt(kioskScreensTable.createdAt, staleBefore)),
      ));
    if (total >= MAX_SCREENS_PER_HOUSEHOLD) throw new TooManyScreens();
    // Named after every screen still listed (stale ones too), so names don't repeat.
    const taken = await db.select({ name: kioskScreensTable.name }).from(kioskScreensTable)
      .where(and(eq(kioskScreensTable.householdId, householdId), isNull(kioskScreensTable.removedAt)));
    const [row] = await db.insert(kioskScreensTable).values({
      id: fixedId ?? randomBytes(18).toString("base64url"),
      householdId,
      name: nextScreenName(taken.map(screen => screen.name)),
      role: "home",
      lastSeenAt: new Date(),
    }).onConflictDoNothing().returning();
    if (!row) {
      // Two requests raced on the same fixed id: the other one made it.
      const existing = fixedId ? await lookUpKioskScreen(fixedId, householdId) : null;
      if (existing === "removed") throw new ScreenRemoved();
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
      .where(and(eq(kioskScreensTable.householdId, householdId), isNull(kioskScreensTable.removedAt)))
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

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * A gym screen's own settings (its unlock PIN and music rooms, migration 0148,
 * lib/gymScreen.ts) go with it when it's removed. Switched to Home they stay,
 * unused (every gym route is a workout screen's), so switching back never
 * leaves the workouts without their PIN. In a savepoint, so before 0148 (no
 * table) the rest still happens.
 */
async function dropGymSettings(tx: Tx, screenId: string): Promise<void> {
  await tx.transaction(async savepoint => {
    await savepoint.execute(sql`DELETE FROM kiosk_gym_settings WHERE screen_id = ${screenId}`);
  }).catch(err => {
    if (!missingTable(err)) throw err;
  });
}

/** Renames a screen, changes its role or its people. A gym screen's PIN and music rooms are kept through a role change. */
export async function updateKioskScreen(
  householdId: number,
  screenId: string,
  changes: { name?: string; role?: KioskRole; memberIds?: number[] },
): Promise<boolean> {
  try {
    return await db.transaction(async tx => {
      const rows = await tx.update(kioskScreensTable).set(changes)
        .where(and(eq(kioskScreensTable.id, screenId), eq(kioskScreensTable.householdId, householdId), isNull(kioskScreensTable.removedAt)))
        .returning({ id: kioskScreensTable.id });
      return rows.length > 0;
    });
  } catch (err) {
    if (missingTable(err)) throw new KioskScreensNeedMigration();
    throw err;
  }
}

/**
 * Removing a screen un-pairs it for good: the row is marked removed (not
 * deleted), so neither its cookie nor an old cookie's derived id can bring it
 * back. Pairing again with the key makes a new screen. A gym screen's PIN and
 * music rooms are deleted with it.
 */
export async function deleteKioskScreen(householdId: number, screenId: string): Promise<boolean> {
  try {
    return await db.transaction(async tx => {
      const rows = await tx.update(kioskScreensTable).set({ removedAt: new Date(), role: "home", memberIds: [] })
        .where(and(eq(kioskScreensTable.id, screenId), eq(kioskScreensTable.householdId, householdId), isNull(kioskScreensTable.removedAt)))
        .returning({ id: kioskScreensTable.id });
      if (rows.length > 0) await dropGymSettings(tx, screenId);
      return rows.length > 0;
    });
  } catch (err) {
    if (missingTable(err)) throw new KioskScreensNeedMigration();
    throw err;
  }
}
