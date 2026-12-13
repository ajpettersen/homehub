// A parent's settings for calendar event series (Settings → Calendar &
// weather): travel minutes for "Leave by 3:40 for Hockey" and "count down to
// this". Keyed by the series key (lib/calendarPeople.ts), never a title.
import { db, calendarSeriesSettingsTable } from "@workspace/db";
import { and, eq, sql } from "drizzle-orm";

export interface SeriesSettings { travelMinutes: number | null; countDown: boolean }

const missingTable = (err: unknown) => (err as { code?: string })?.code === "42P01"
  || (err as { cause?: { code?: string } })?.cause?.code === "42P01";

/** Most series settings kept per household (the oldest go first). */
export const MAX_SERIES_SETTINGS = 500;

/** Every series setting of the household. Before migration 0092: none. */
export async function loadSeriesSettings(householdId: number): Promise<Map<string, SeriesSettings>> {
  const rows = await db.select({
    key: calendarSeriesSettingsTable.seriesKey,
    travelMinutes: calendarSeriesSettingsTable.travelMinutes,
    countDown: calendarSeriesSettingsTable.countDown,
  }).from(calendarSeriesSettingsTable).where(eq(calendarSeriesSettingsTable.householdId, householdId))
    .catch(err => { if (missingTable(err)) return []; throw err; });
  return new Map(rows.map(row => [row.key, { travelMinutes: row.travelMinutes, countDown: row.countDown }]));
}

/** Saves a series' settings; with no travel time and no countdown the row is removed. */
export async function saveSeriesSettings(householdId: number, seriesKey: string, settings: SeriesSettings): Promise<void> {
  if (settings.travelMinutes === null && !settings.countDown) {
    await db.delete(calendarSeriesSettingsTable).where(and(
      eq(calendarSeriesSettingsTable.householdId, householdId),
      eq(calendarSeriesSettingsTable.seriesKey, seriesKey),
    ));
    return;
  }
  await db.insert(calendarSeriesSettingsTable)
    .values({ householdId, seriesKey, ...settings })
    .onConflictDoUpdate({
      target: [calendarSeriesSettingsTable.householdId, calendarSeriesSettingsTable.seriesKey],
      set: { ...settings, updatedAt: sql`now()` },
    });
  // Series that left the calendar keep their rows; keep only the newest few hundred.
  await db.execute(sql`
    DELETE FROM calendar_series_settings
    WHERE household_id = ${householdId} AND series_key NOT IN (
      SELECT series_key FROM calendar_series_settings WHERE household_id = ${householdId}
      ORDER BY updated_at DESC LIMIT ${MAX_SERIES_SETTINGS}
    )`);
}
