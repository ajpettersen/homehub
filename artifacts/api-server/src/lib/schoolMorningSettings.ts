import { db, kioskSchoolMorningSettingsTable } from "@workspace/db";
import { eq } from "drizzle-orm";
import { isMissingTable, sqlState } from "./dbErrors";
import { getHatchSnapshot, hatchFailuresOnly } from "./hatchClient";
import { logger } from "./logger";
import { loadHatchAccount } from "./hatchCredentials";
import { loadHatchLightOwners } from "./hatchLightOwners";
import { SCHOOL_MORNING_DEFAULTS, earliestKidWake, parseSchoolMorningSettings, type SchoolMorningSettings } from "./schoolMorningRules";

export * from "./schoolMorningRules";

/**
 * The wall screen's School morning view (Settings → Wall screen → School
 * morning, migrations 0109 and 0115). On school days it replaces Home from
 * the earlier of the kids' first Hatch wake-up and the parent's start (minutes
 * before the bus, else the older clock time, else 60 minutes before) until the
 * morning departure has gone; the screen works
 * out the window from its own clock (components/kiosk/schoolMorningView.ts).
 * The server only says whether it's on, the parent's start time,
 * and today's earliest kids' Hatch wake-up as "HH:MM".
 */

export class SchoolMorningNeedsMigration extends Error {
  constructor(readonly migration: "0109" | "0115") { super(`Migration ${migration} hasn't been applied`); }
}

/** The column isn't there yet (start_lead_min before migration 0115). */
const isMissingColumn = (err: unknown) => sqlState(err) === "42703";

export async function getSchoolMorningSettings(householdId: number): Promise<SchoolMorningSettings> {
  const t = kioskSchoolMorningSettingsTable;
  const read = (withLead: boolean) => db.select(withLead ? { enabled: t.enabled, startTime: t.startTime, startLeadMin: t.startLeadMin } : { enabled: t.enabled, startTime: t.startTime })
    .from(t)
    .where(eq(t.householdId, householdId))
    .then(rows => rows[0] ?? null);
  // Before migration 0115: the row without the minutes (it then starts at start_time, else 60 minutes before).
  const row = await read(true)
    .catch(err => isMissingColumn(err) ? read(false) : Promise.reject(err))
    .catch(err => {
      // Before migration 0109: the defaults (on, an hour before the bus).
      if (!isMissingTable(err)) console.error("Failed to read school morning settings", sqlState(err) ?? (err as Error)?.name);
      return null;
    });
  return parseSchoolMorningSettings(row) ?? { ...SCHOOL_MORNING_DEFAULTS };
}

export async function saveSchoolMorningSettings(householdId: number, settings: SchoolMorningSettings): Promise<void> {
  const write = (withLead: boolean) => {
    const values = withLead ? { ...settings, updatedAt: new Date() }
      : { enabled: settings.enabled, startTime: settings.startTime, updatedAt: new Date() };
    return db.insert(kioskSchoolMorningSettingsTable)
      .values({ householdId, ...values })
      .onConflictDoUpdate({ target: kioskSchoolMorningSettingsTable.householdId, set: values });
  };
  await write(true)
    .catch(err => {
      // Before 0115: everything but the minutes still saves; the minutes themselves need it.
      if (isMissingColumn(err)) {
        if (settings.startLeadMin !== null) throw new SchoolMorningNeedsMigration("0115");
        return write(false);
      }
      throw err;
    })
    .catch(err => {
      if (isMissingTable(err)) throw new SchoolMorningNeedsMigration("0109");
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
/**
 * The last wake-up read for each household's day. While Hatch is held off or
 * slow, the same day's answer stands, so a morning routine that the Hatch
 * opened on a day off (lib/routineWindowRules.ts) doesn't close because one
 * read failed. Only "HH:MM" or null; a new day starts empty.
 */
const lastWake = new Map<number, { day: string; wake: string | null }>();

/** Today's earliest kids' Hatch wake-up, "HH:MM", or null (no Hatch, nothing today, or Hatch slow or down with nothing read today). */
export async function hatchWakeToday(householdId: number, today: string): Promise<string | null> {
  const remembered = () => { const last = lastWake.get(householdId); return last?.day === today ? last.wake : null; };
  const failedAt = wakeFailures.get(householdId);
  if (failedAt !== undefined && Date.now() - failedAt < WAKE_FAILURE_HOLD_MS) return remembered();
  const found = await loadHatchAccount(householdId);
  if (!found) { lastWake.delete(householdId); return null; }
  const loading = getHatchSnapshot(found.account, hatchFailuresOnly(logger), { freshMs: WAKE_FRESH_MS })
    .then(snapshot => {
      // Null: Hatch refused or couldn't be reached and nothing is cached. Hold off, as the login back-off does.
      if (snapshot) wakeFailures.delete(householdId); else wakeFailures.set(householdId, Date.now());
      return snapshot;
    }, () => { wakeFailures.set(householdId, Date.now()); return null; });
  let timer: NodeJS.Timeout | undefined;
  // Slow: answer without it; the read carries on and the next poll finds it in Hatch's cache.
  const snapshot = await Promise.race([loading, new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), WAKE_WAIT_MS); timer.unref?.(); })]);
  clearTimeout(timer);
  if (!snapshot) return remembered();
  // Whose light is whose, when a parent said (a kid's original Restore then counts; a parent's light never does).
  const owners = await loadHatchLightOwners(householdId).catch(() => undefined);
  const wake = earliestKidWake(snapshot, today, owners);
  lastWake.set(householdId, { day: today, wake });
  return wake;
}
