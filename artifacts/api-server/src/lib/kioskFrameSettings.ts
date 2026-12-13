import { db, kioskFramesTable } from "@workspace/db";
import { eq, sql } from "drizzle-orm";

import { FRAME_DEFAULT_MINUTES, frameFromRow, type FrameIdleMinutes, type FrameSchedule, type FrameSettings } from "./kioskFrame";

export { FRAME_IDLE_CHOICES, frameForScreen, parseIdleMinutes, parseSchedule, type FrameSettings, type ScreenFrame } from "./kioskFrame";

/** Thrown when saving before migration 0095 has been applied. */
export class FrameNeedsMigration extends Error {}

/** Postgres's error code; Drizzle can wrap the driver's error in `cause`. */
function errorCode(err: unknown): string | undefined {
  const found = err as { code?: string; cause?: { code?: string } } | null;
  return found?.code ?? found?.cause?.code;
}

function migrationMissing(err: unknown): never {
  if (errorCode(err) === "42P01") throw new FrameNeedsMigration("Migration 0095 hasn't been applied");
  throw err;
}

/** The frame's settings. Before migration 0095 (or on a failed read) it's simply off. */
export async function getFrameSettings(householdId: number): Promise<FrameSettings> {
  const row = await db.select({
    idleMinutes: kioskFramesTable.idleMinutes,
    scheduleOn: kioskFramesTable.scheduleOn,
    days: kioskFramesTable.days,
    frameFrom: kioskFramesTable.frameFrom,
    frameUntil: kioskFramesTable.frameUntil,
    photoUpdatedAt: kioskFramesTable.photoUpdatedAt,
    // Never read the photo's bytes just to say whether there is one.
    hasPhoto: sql<boolean>`${kioskFramesTable.photo} IS NOT NULL`,
  }).from(kioskFramesTable)
    .where(eq(kioskFramesTable.householdId, householdId))
    .then(rows => rows[0] ?? null)
    .catch(err => {
      if (errorCode(err) !== "42P01") console.error("Failed to read wall screen frame settings", errorCode(err) ?? (err as Error)?.name);
      return null;
    });
  return frameFromRow(row);
}

/** Saves when it comes up (idle timing and schedule). The photo is untouched. */
export async function saveFrameTiming(householdId: number, idleMinutes: FrameIdleMinutes, schedule: FrameSchedule): Promise<void> {
  const values = { idleMinutes, scheduleOn: schedule.on, days: schedule.days, frameFrom: schedule.from, frameUntil: schedule.until, updatedAt: new Date() };
  await db.insert(kioskFramesTable)
    .values({ householdId, ...values })
    .onConflictDoUpdate({ target: kioskFramesTable.householdId, set: values })
    .catch(migrationMissing);
}

/**
 * Saves the photo (already checked and stripped). The first photo, with
 * nothing yet set to bring the frame up, switches the idle timing on;
 * otherwise the timing is left alone.
 */
export async function saveFramePhoto(householdId: number, mimeType: string, photo: Buffer): Promise<void> {
  const updatedAt = new Date();
  await db.insert(kioskFramesTable)
    .values({ householdId, idleMinutes: FRAME_DEFAULT_MINUTES, mimeType, photo, photoUpdatedAt: updatedAt, updatedAt })
    .onConflictDoUpdate({
      target: kioskFramesTable.householdId,
      set: {
        mimeType, photo, photoUpdatedAt: updatedAt, updatedAt,
        idleMinutes: sql`CASE WHEN ${kioskFramesTable.photo} IS NULL AND ${kioskFramesTable.idleMinutes} = 0 AND NOT ${kioskFramesTable.scheduleOn} THEN ${FRAME_DEFAULT_MINUTES} ELSE ${kioskFramesTable.idleMinutes} END`,
      },
    })
    .catch(migrationMissing);
}

/** Removes the photo; without one the frame never shows, whatever the timing says. */
export async function removeFramePhoto(householdId: number): Promise<void> {
  await db.update(kioskFramesTable)
    .set({ mimeType: null, photo: null, photoUpdatedAt: null, updatedAt: new Date() })
    .where(eq(kioskFramesTable.householdId, householdId))
    .catch(migrationMissing);
}

export async function getFramePhoto(householdId: number): Promise<{ mimeType: string; photo: Buffer } | null> {
  const [row] = await db.select({ mimeType: kioskFramesTable.mimeType, photo: kioskFramesTable.photo })
    .from(kioskFramesTable)
    .where(eq(kioskFramesTable.householdId, householdId))
    .catch(err => { if (errorCode(err) === "42P01") return []; throw err; });
  return row?.mimeType && row.photo ? { mimeType: row.mimeType, photo: row.photo } : null;
}
