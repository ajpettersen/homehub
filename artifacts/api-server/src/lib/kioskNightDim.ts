import { db, kioskNightDimSettingsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { isMissingTable, sqlState } from "./dbErrors";
import { nightDimFromRow, type NightDimSettings } from "./kioskNightDimRules";

export { NIGHT_DIM_CHOICES, NIGHT_DIM_DEFAULTS, NIGHT_DIM_MAX, NIGHT_DIM_MIN, parseNightDim, type NightDimSettings } from "./kioskNightDimRules";

/**
 * Dimming the wall tablet at night (Settings → Wall screen → Dim at night,
 * migration 0120). The screen gets it read-only in /api/kiosk/summary as
 * `nightDim`; the wall screen app (11 and later) does the dimming.
 */

export class NightDimNeedsMigration extends Error {}

export async function getNightDim(householdId: number): Promise<NightDimSettings> {
  const row = await db.select({ enabled: kioskNightDimSettingsTable.enabled, level: kioskNightDimSettingsTable.level })
    .from(kioskNightDimSettingsTable)
    .where(eq(kioskNightDimSettingsTable.householdId, householdId))
    .then(rows => rows[0] ?? null)
    .catch(err => {
      // Before migration 0120: the defaults.
      if (!isMissingTable(err)) console.error("Failed to read night dim settings", sqlState(err) ?? (err as Error)?.name);
      return null;
    });
  return nightDimFromRow(row);
}

export async function saveNightDim(householdId: number, settings: NightDimSettings): Promise<void> {
  const values = { enabled: settings.enabled, level: settings.level, updatedAt: new Date() };
  await db.insert(kioskNightDimSettingsTable)
    .values({ householdId, ...values })
    .onConflictDoUpdate({ target: kioskNightDimSettingsTable.householdId, set: values })
    .catch(err => {
      if (isMissingTable(err)) throw new NightDimNeedsMigration("Migration 0120 hasn't been applied");
      throw err;
    });
}
