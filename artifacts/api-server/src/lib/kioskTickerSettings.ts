import { db, kioskTickerSettingsTable } from "@workspace/db";
import { eq } from "drizzle-orm";

import { isMissingTable, sqlState } from "./dbErrors";
import { TICKER_DEFAULTS, parseTickerSettings, type TickerSettings } from "./kioskTicker";

export class TickerNeedsMigration extends Error {}

/** A household's ticker settings, plus the season's first snow day the server stored. Defaults before migration 0106. */
export async function getTickerSettings(householdId: number): Promise<{ settings: TickerSettings; firstSnowOn: string | null }> {
  const row = await db.select().from(kioskTickerSettingsTable)
    .where(eq(kioskTickerSettingsTable.householdId, householdId))
    .then(rows => rows[0] ?? null)
    .catch(err => {
      if (!isMissingTable(err)) console.error("Failed to read wall screen ticker settings", sqlState(err) ?? (err as Error)?.name);
      return null;
    });
  if (!row) return { settings: { ...TICKER_DEFAULTS }, firstSnowOn: null };
  return { settings: parseTickerSettings(row) ?? { ...TICKER_DEFAULTS }, firstSnowOn: row.firstSnowOn ?? null };
}

export async function saveTickerSettings(householdId: number, settings: TickerSettings): Promise<void> {
  const values = { ...settings, updatedAt: new Date() };
  await db.insert(kioskTickerSettingsTable)
    .values({ householdId, ...values })
    .onConflictDoUpdate({ target: kioskTickerSettingsTable.householdId, set: values })
    .catch(err => {
      if (isMissingTable(err)) throw new TickerNeedsMigration("Migration 0106 hasn't been applied");
      throw err;
    });
}

/** Remembers the season's first snow day. Best effort: before 0106, or on any error, it's just not remembered. */
export async function saveFirstSnow(householdId: number, date: string): Promise<void> {
  await db.insert(kioskTickerSettingsTable)
    .values({ householdId, firstSnowOn: date })
    .onConflictDoUpdate({ target: kioskTickerSettingsTable.householdId, set: { firstSnowOn: date } })
    .catch(err => {
      if (!isMissingTable(err)) console.error("Failed to save the first snow day", sqlState(err) ?? (err as Error)?.name);
    });
}
