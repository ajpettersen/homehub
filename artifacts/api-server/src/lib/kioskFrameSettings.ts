import { db, kioskFramePhotosTable, kioskFrameSettingsTable } from "@workspace/db";
import { eq } from "drizzle-orm";

import { FRAME_DEFAULTS, parseFrameSettings, type KioskFrameSettings } from "./kioskFrame";

export { FRAME_DEFAULTS, parseFrameSettings, type KioskFrameSettings } from "./kioskFrame";

/** Thrown when saving before migration 0091 has been applied. */
export class FrameSettingsNeedMigration extends Error {}

function errorCode(err: unknown): string | undefined {
  return (err as { code?: string })?.code;
}

function missingTable(err: unknown, what: string): null {
  // Before migration 0091 the tables don't exist: frame mode is simply off.
  if (errorCode(err) !== "42P01") console.error(`Failed to read wall screen ${what}`, errorCode(err) ?? (err as Error)?.name);
  return null;
}

export async function getFrameSettings(householdId: number): Promise<KioskFrameSettings> {
  const row = await db.select().from(kioskFrameSettingsTable)
    .where(eq(kioskFrameSettingsTable.householdId, householdId))
    .then(rows => rows[0] ?? null)
    .catch(err => missingTable(err, "frame settings"));
  if (!row) return { ...FRAME_DEFAULTS };
  return parseFrameSettings({ enabled: row.enabled, days: row.days, from: row.frameFrom, until: row.frameUntil }) ?? { ...FRAME_DEFAULTS };
}

export async function saveFrameSettings(householdId: number, settings: KioskFrameSettings): Promise<void> {
  const values = { enabled: settings.enabled, days: settings.days, frameFrom: settings.from, frameUntil: settings.until, updatedAt: new Date() };
  await db.insert(kioskFrameSettingsTable)
    .values({ householdId, ...values })
    .onConflictDoUpdate({ target: kioskFrameSettingsTable.householdId, set: values })
    .catch(err => {
      if (errorCode(err) === "42P01") throw new FrameSettingsNeedMigration("Migration 0091 hasn't been applied");
      throw err;
    });
}

/** Changes whenever the photo does, so the screen can cache it by URL. Null without a photo. */
export async function getFramePhotoVersion(householdId: number): Promise<string | null> {
  const row = await db.select({ updatedAt: kioskFramePhotosTable.updatedAt }).from(kioskFramePhotosTable)
    .where(eq(kioskFramePhotosTable.householdId, householdId))
    .then(rows => rows[0] ?? null)
    .catch(err => missingTable(err, "frame photo"));
  return row ? String(row.updatedAt.getTime()) : null;
}

export async function getFramePhoto(householdId: number): Promise<{ mimeType: string; bytes: Buffer } | null> {
  return db.select({ mimeType: kioskFramePhotosTable.mimeType, bytes: kioskFramePhotosTable.bytes }).from(kioskFramePhotosTable)
    .where(eq(kioskFramePhotosTable.householdId, householdId))
    .then(rows => rows[0] ?? null)
    .catch(err => missingTable(err, "frame photo"));
}

export async function saveFramePhoto(householdId: number, photo: { mimeType: string; bytes: Buffer }): Promise<Date> {
  const updatedAt = new Date();
  await db.insert(kioskFramePhotosTable)
    .values({ householdId, ...photo, updatedAt })
    .onConflictDoUpdate({ target: kioskFramePhotosTable.householdId, set: { ...photo, updatedAt } })
    .catch(err => {
      if (errorCode(err) === "42P01") throw new FrameSettingsNeedMigration("Migration 0091 hasn't been applied");
      throw err;
    });
  return updatedAt;
}

export async function deleteFramePhoto(householdId: number): Promise<void> {
  await db.delete(kioskFramePhotosTable).where(eq(kioskFramePhotosTable.householdId, householdId))
    .catch(err => { if (errorCode(err) !== "42P01") throw err; });
}

/**
 * What the wall screen needs: the schedule and the photo's version, or null
 * when frame mode is off or there's no photo to frame.
 */
export async function getScreenFrame(householdId: number): Promise<(KioskFrameSettings & { photoVersion: string }) | null> {
  const settings = await getFrameSettings(householdId);
  if (!settings.enabled) return null;
  const photoVersion = await getFramePhotoVersion(householdId);
  return photoVersion ? { ...settings, photoVersion } : null;
}
