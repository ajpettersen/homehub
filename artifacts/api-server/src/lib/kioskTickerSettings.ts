import { db, kioskTickerSettingsTable } from "@workspace/db";
import { eq, sql } from "drizzle-orm";

import { isMissingTable, sqlState } from "./dbErrors";
import { TICKER_DEFAULTS, VERSE_DEFAULT_HOURS, parseTickerSettings, type TickerSettings } from "./kioskTicker";

/** Saving needs a migration that hasn't been applied; the message is its number ("0110", "0119"). */
export class TickerNeedsMigration extends Error {}

/** Postgres's "no such column": migration 0119 (verse_hours) hasn't been applied. */
const isMissingColumn = (err: unknown) => sqlState(err) === "42703";

/** The verse's stored hours (null: none picked, before 0119, or unreadable). Plain SQL: the column isn't in the Drizzle table. */
async function readVerseHours(householdId: number): Promise<number | null> {
  try {
    const result = await db.execute(sql`SELECT verse_hours FROM kiosk_ticker_settings WHERE household_id = ${householdId}`);
    const hours = (result.rows[0] as { verse_hours?: unknown } | undefined)?.verse_hours;
    return typeof hours === "number" ? hours : null;
  } catch (err) {
    // Only the hours fall back to 3: a failed read here never turns a switched-off verse back on.
    if (!isMissingColumn(err) && !isMissingTable(err)) console.error("Failed to read the verse's hours", sqlState(err) ?? (err as Error)?.name);
    return null;
  }
}

/** A household's ticker settings, plus the season's first snow day the server stored. Defaults before migration 0110. */
export async function getTickerSettings(householdId: number): Promise<{ settings: TickerSettings; firstSnowOn: string | null }> {
  const read = Promise.all([
    db.select().from(kioskTickerSettingsTable).where(eq(kioskTickerSettingsTable.householdId, householdId)).then(rows => rows[0] ?? null),
    readVerseHours(householdId),
  ]);
  const [row, verseHours] = await read.catch(err => {
    if (!isMissingTable(err)) console.error("Failed to read wall screen ticker settings", sqlState(err) ?? (err as Error)?.name);
    return [null, null] as const;
  });
  if (!row) return { settings: { ...TICKER_DEFAULTS }, firstSnowOn: null };
  return { settings: parseTickerSettings({ ...row, verseHours }) ?? { ...TICKER_DEFAULTS }, firstSnowOn: row.firstSnowOn ?? null };
}

/** Saves all of it, or nothing. Before 0119 everything but the verse's hours saves; hours other than 3 need it. */
export async function saveTickerSettings(householdId: number, settings: TickerSettings): Promise<void> {
  const { verseHours, ...rest } = settings;
  const values = { ...rest, updatedAt: new Date() };
  await db.transaction(async tx => {
    await tx.insert(kioskTickerSettingsTable)
      .values({ householdId, ...values })
      .onConflictDoUpdate({ target: kioskTickerSettingsTable.householdId, set: values });
    if (verseHours === VERSE_DEFAULT_HOURS) {
      // The default needs no column: before 0119 there's nothing to write, after it the stored value is reset.
      await tx.execute(sql`SAVEPOINT verse_hours`);
      try {
        await tx.execute(sql`UPDATE kiosk_ticker_settings SET verse_hours = NULL WHERE household_id = ${householdId}`);
      } catch (err) {
        if (!isMissingColumn(err)) throw err;
        await tx.execute(sql`ROLLBACK TO SAVEPOINT verse_hours`);
      }
    } else {
      await tx.execute(sql`UPDATE kiosk_ticker_settings SET verse_hours = ${verseHours} WHERE household_id = ${householdId}`);
    }
  }).catch(err => {
    if (isMissingTable(err)) throw new TickerNeedsMigration("0110");
    if (isMissingColumn(err)) throw new TickerNeedsMigration("0119");
    throw err;
  });
}

/** Remembers the season's first snow day. Best effort: before 0110, or on any error, it's just not remembered. */
export async function saveFirstSnow(householdId: number, date: string): Promise<void> {
  await db.insert(kioskTickerSettingsTable)
    .values({ householdId, firstSnowOn: date })
    .onConflictDoUpdate({ target: kioskTickerSettingsTable.householdId, set: { firstSnowOn: date } })
    .catch(err => {
      if (!isMissingTable(err)) console.error("Failed to save the first snow day", sqlState(err) ?? (err as Error)?.name);
    });
}
