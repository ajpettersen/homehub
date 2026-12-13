import { db, kioskFrameSettingsTable } from "@workspace/db";
import { eq, sql } from "drizzle-orm";

import { FRAME_DEFAULT_MINUTES, frameFromRow, type FrameIdleMinutes, type FrameSettings } from "./kioskFrame";

export { FRAME_IDLE_CHOICES, frameForScreen, parseIdleMinutes, type FrameSettings } from "./kioskFrame";

export class FrameNeedsMigration extends Error {}

/** Postgres's error code; Drizzle can wrap the driver's error in `cause`. */
function errorCode(err: unknown): string | undefined {
  const found = err as { code?: string; cause?: { code?: string } } | null;
  return found?.code ?? found?.cause?.code;
}

function migrationMissing(err: unknown): never {
  if (errorCode(err) === "42P01") throw new FrameNeedsMigration("Migration 0091 hasn't been applied");
  throw err;
}

/** The frame's settings. Before migration 0091 (or on a failed read) it's simply off. */
export async function getFrameSettings(householdId: number): Promise<FrameSettings> {
  const row = await db.select({
    idleMinutes: kioskFrameSettingsTable.idleMinutes,
    photoUpdatedAt: kioskFrameSettingsTable.photoUpdatedAt,
    // Never read the photo's bytes just to say whether there is one.
    hasPhoto: sql<boolean>`${kioskFrameSettingsTable.photo} IS NOT NULL`,
  }).from(kioskFrameSettingsTable)
    .where(eq(kioskFrameSettingsTable.householdId, householdId))
    .then(rows => rows[0] ?? null)
    .catch(err => {
      if (errorCode(err) !== "42P01") console.error("Failed to read wall screen frame settings", errorCode(err) ?? (err as Error)?.name);
      return null;
    });
  return frameFromRow(row);
}

export async function saveFrameIdleMinutes(householdId: number, idleMinutes: FrameIdleMinutes): Promise<void> {
  const updatedAt = new Date();
  await db.insert(kioskFrameSettingsTable)
    .values({ householdId, idleMinutes, updatedAt })
    .onConflictDoUpdate({ target: kioskFrameSettingsTable.householdId, set: { idleMinutes, updatedAt } })
    .catch(migrationMissing);
}

/** Saves the frame photo. The first photo switches the frame on; a later one leaves the timing alone. */
export async function saveFramePhoto(householdId: number, mimeType: string, photo: Buffer): Promise<void> {
  const updatedAt = new Date();
  await db.insert(kioskFrameSettingsTable)
    .values({ householdId, idleMinutes: FRAME_DEFAULT_MINUTES, mimeType, photo, photoUpdatedAt: updatedAt, updatedAt })
    .onConflictDoUpdate({ target: kioskFrameSettingsTable.householdId, set: { mimeType, photo, photoUpdatedAt: updatedAt, updatedAt } })
    .catch(migrationMissing);
}

/** Removes the photo; without one the frame never shows, whatever the timing says. */
export async function removeFramePhoto(householdId: number): Promise<void> {
  await db.update(kioskFrameSettingsTable)
    .set({ mimeType: null, photo: null, photoUpdatedAt: null, updatedAt: new Date() })
    .where(eq(kioskFrameSettingsTable.householdId, householdId))
    .catch(migrationMissing);
}

export async function getFramePhoto(householdId: number): Promise<{ mimeType: string; photo: Buffer } | null> {
  const [row] = await db.select({ mimeType: kioskFrameSettingsTable.mimeType, photo: kioskFrameSettingsTable.photo })
    .from(kioskFrameSettingsTable)
    .where(eq(kioskFrameSettingsTable.householdId, householdId))
    .catch(err => { if (errorCode(err) === "42P01") return []; throw err; });
  return row?.mimeType && row.photo ? { mimeType: row.mimeType, photo: row.photo } : null;
}
