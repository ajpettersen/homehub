import { db, kioskWakeSettingsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { WAKE_SENSITIVITY_DEFAULT } from "./wakeWord";

export interface WakeSettings {
  enabled: boolean;
  wakeName: string | null;
  /** 1–10. */
  sensitivity: number;
  quietStart: string | null;
  quietEnd: string | null;
}

export const WAKE_DEFAULTS: WakeSettings = {
  enabled: false,
  wakeName: null,
  sensitivity: WAKE_SENSITIVITY_DEFAULT,
  quietStart: null,
  quietEnd: null,
};

export class WakeSettingsNeedMigration extends Error {}

function errorCode(err: unknown): string | undefined {
  return (err as { code?: string })?.code;
}

export async function getWakeSettings(householdId: number): Promise<WakeSettings> {
  const row = await db.select().from(kioskWakeSettingsTable)
    .where(eq(kioskWakeSettingsTable.householdId, householdId))
    .then(rows => rows[0] ?? null)
    .catch(err => {
      // Before migration 0060 the table doesn't exist: the wake word is off.
      // (Not the shared logger: importing it here would start pino's worker in unit tests.)
      if (errorCode(err) !== "42P01") console.error("Failed to read wall screen wake settings", errorCode(err) ?? (err as Error)?.name);
      return null;
    });
  if (!row) return { ...WAKE_DEFAULTS };
  return {
    enabled: row.enabled,
    wakeName: row.wakeName,
    sensitivity: row.sensitivity,
    quietStart: row.quietStart,
    quietEnd: row.quietEnd,
  };
}

export async function saveWakeSettings(householdId: number, settings: WakeSettings): Promise<void> {
  const values = { ...settings, updatedAt: new Date() };
  await db.insert(kioskWakeSettingsTable)
    .values({ householdId, ...values })
    .onConflictDoUpdate({ target: kioskWakeSettingsTable.householdId, set: values })
    .catch(err => {
      if (errorCode(err) === "42P01") throw new WakeSettingsNeedMigration("Migration 0060 hasn't been applied");
      throw err;
    });
}
