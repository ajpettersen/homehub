import { db, kioskWeatherEffectSettingsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { isMissingTable, sqlState } from "./dbErrors";

/**
 * Falling snow and rain behind the wall screen's Home (Settings → Wall screen
 * → Snow and rain, migration 0111). One switch, on by default; the screen
 * decides from the current weather code whether anything falls.
 */

export class WeatherEffectsNeedMigration extends Error {}

export async function getWeatherEffectsEnabled(householdId: number): Promise<boolean> {
  const row = await db.select({ enabled: kioskWeatherEffectSettingsTable.enabled })
    .from(kioskWeatherEffectSettingsTable)
    .where(eq(kioskWeatherEffectSettingsTable.householdId, householdId))
    .then(rows => rows[0] ?? null)
    .catch(err => {
      // Before migration 0111: on.
      if (!isMissingTable(err)) console.error("Failed to read weather effect settings", sqlState(err) ?? (err as Error)?.name);
      return null;
    });
  return row?.enabled !== false;
}

export async function saveWeatherEffectsEnabled(householdId: number, enabled: boolean): Promise<void> {
  const values = { enabled, updatedAt: new Date() };
  await db.insert(kioskWeatherEffectSettingsTable)
    .values({ householdId, ...values })
    .onConflictDoUpdate({ target: kioskWeatherEffectSettingsTable.householdId, set: values })
    .catch(err => {
      if (isMissingTable(err)) throw new WeatherEffectsNeedMigration("Migration 0111 hasn't been applied");
      throw err;
    });
}
