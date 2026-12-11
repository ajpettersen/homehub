import { db, kioskDisplaySettingsTable } from "@workspace/db";
import { eq } from "drizzle-orm";

import { DISPLAY_DEFAULTS, parseDisplaySettings, type KioskDisplaySettings } from "./kioskDisplay";

export { CUSTOM_DEFAULTS, DISPLAY_DEFAULTS, parseDisplaySettings, type KioskDisplaySettings } from "./kioskDisplay";

export class DisplaySettingsNeedMigration extends Error {}

function errorCode(err: unknown): string | undefined {
  return (err as { code?: string })?.code;
}

export async function getDisplaySettings(householdId: number): Promise<KioskDisplaySettings> {
  const row = await db.select().from(kioskDisplaySettingsTable)
    .where(eq(kioskDisplaySettingsTable.householdId, householdId))
    .then(rows => rows[0] ?? null)
    .catch(err => {
      // Before migration 0067 the table doesn't exist: automatic, as before.
      if (errorCode(err) !== "42P01") console.error("Failed to read wall screen display settings", errorCode(err) ?? (err as Error)?.name);
      return null;
    });
  return parseDisplaySettings(row) ?? { ...DISPLAY_DEFAULTS };
}

export async function saveDisplaySettings(householdId: number, settings: KioskDisplaySettings): Promise<void> {
  const values = { ...settings, updatedAt: new Date() };
  await db.insert(kioskDisplaySettingsTable)
    .values({ householdId, ...values })
    .onConflictDoUpdate({ target: kioskDisplaySettingsTable.householdId, set: values })
    .catch(err => {
      if (errorCode(err) === "42P01") throw new DisplaySettingsNeedMigration("Migration 0067 hasn't been applied");
      throw err;
    });
}
