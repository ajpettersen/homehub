import { db, kioskSchoolMorningSettingsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { isMissingTable, sqlState } from "./dbErrors";
import { getHatchSnapshot } from "./hatchClient";
import { loadHatchAccount } from "./hatchCredentials";
import { SCHOOL_MORNING_DEFAULTS, earliestKidWake, parseSchoolMorningSettings, type SchoolMorningSettings } from "./schoolMorningRules";

export * from "./schoolMorningRules";

/**
 * The wall screen's School morning view (Settings → Wall screen → School
 * morning, migration 0106). On school days it replaces Home from the kids'
 * first Hatch wake-up until the morning departure has gone; the screen works
 * out the window from its own clock (components/kiosk/schoolMorningView.ts).
 * The server only says whether it's on, the parent's fallback start time,
 * and today's earliest kids' Hatch wake-up as "HH:MM".
 */

export class SchoolMorningNeedsMigration extends Error {}

export async function getSchoolMorningSettings(householdId: number): Promise<SchoolMorningSettings> {
  const row = await db.select({ enabled: kioskSchoolMorningSettingsTable.enabled, startTime: kioskSchoolMorningSettingsTable.startTime })
    .from(kioskSchoolMorningSettingsTable)
    .where(eq(kioskSchoolMorningSettingsTable.householdId, householdId))
    .then(rows => rows[0] ?? null)
    .catch(err => {
      // Before migration 0106: the defaults (on, no start time of its own).
      if (!isMissingTable(err)) console.error("Failed to read school morning settings", sqlState(err) ?? (err as Error)?.name);
      return null;
    });
  return parseSchoolMorningSettings(row) ?? { ...SCHOOL_MORNING_DEFAULTS };
}

export async function saveSchoolMorningSettings(householdId: number, settings: SchoolMorningSettings): Promise<void> {
  const values = { ...settings, updatedAt: new Date() };
  await db.insert(kioskSchoolMorningSettingsTable)
    .values({ householdId, ...values })
    .onConflictDoUpdate({ target: kioskSchoolMorningSettingsTable.householdId, set: values })
    .catch(err => {
      if (isMissingTable(err)) throw new SchoolMorningNeedsMigration("Migration 0106 hasn't been applied");
      throw err;
    });
}

// ---------------------------------------------------------------------------
// Hatch: the kids' first wake-up today

/** Schedules change rarely: a copy up to 6 hours old is fine, so this adds at most a few Hatch reads a day. */
const WAKE_FRESH_MS = 6 * 60 * 60_000;
/** The summary never waits longer than this; a slow Hatch fills in on the next refresh. */
const WAKE_WAIT_MS = 1_500;

/** After Hatch fails (down, refused, no login), the wall screen's polls don't ask again for this long. */
const WAKE_FAILURE_HOLD_MS = 15 * 60_000;
const wakeFailures = new Map<number, number>();

/** Today's earliest kids' Hatch wake-up, "HH:MM", or null (no Hatch, nothing today, or Hatch slow or down). */
export async function hatchWakeToday(householdId: number, today: string): Promise<string | null> {
  const failedAt = wakeFailures.get(householdId);
  if (failedAt !== undefined && Date.now() - failedAt < WAKE_FAILURE_HOLD_MS) return null;
  const found = await loadHatchAccount(householdId);
  if (!found) return null;
  const loading = getHatchSnapshot(found.account, undefined, { freshMs: WAKE_FRESH_MS })
    .then(snapshot => {
      // Null: Hatch refused or couldn't be reached and nothing is cached. Hold off, as the login back-off does.
      if (snapshot) wakeFailures.delete(householdId); else wakeFailures.set(householdId, Date.now());
      return snapshot;
    }, () => { wakeFailures.set(householdId, Date.now()); return null; });
  let timer: NodeJS.Timeout | undefined;
  // Slow: answer without it; the read carries on and the next poll finds it in Hatch's cache.
  const snapshot = await Promise.race([loading, new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), WAKE_WAIT_MS); timer.unref?.(); })]);
  clearTimeout(timer);
  return earliestKidWake(snapshot, today);
}
