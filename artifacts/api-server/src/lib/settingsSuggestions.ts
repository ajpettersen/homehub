// Settings → "Not set up yet" (routes/settingsSuggestions.ts, web
// components/settings/SettingsSuggestions.tsx): which useful things a household
// hasn't set up, as yes/no only. Never a link, name, code or anything stored
// behind a setting: the facts below are each "is there one?".
//
// It never calls a provider (Spotify, Sonos, Hatch, calendars): only HomeHub's
// own tables, and the env fallbacks those features already use.

import { db, familyMembersTable, hatchConnectionsTable, kioskDeparturesTable, kioskExitPinsTable, kioskRemindersTable,
  kioskSchoolSettingsTable, sonosConnectionsTable, spotifyConnectionsTable } from "@workspace/db";
import { and, eq } from "drizzle-orm";
import { nullIfMissingTable } from "./dbErrors";
import { calendarsToShow, getKioskFeedConfig } from "./kioskFeedSettings";
import { getSchoolCalendarSettings } from "./schoolCalendars";
import { getWakeSettings } from "./kioskWakeSettings";

export { SUGGESTION_IDS, TIP_IDS, isHideableId, isSuggestionId, suggestionsFor, type HouseholdSetupFacts, type SuggestionId, type SuggestionViewer } from "./settingsSuggestionRules";
import type { HouseholdSetupFacts } from "./settingsSuggestionRules";

async function exists(read: Promise<unknown[]>): Promise<boolean | null> {
  const rows = await nullIfMissingTable(read);
  return rows === null ? null : rows.length > 0;
}

/** Reads the household's facts. A check that fails on its own counts as "can't tell", never as "not set up". */
export async function loadHouseholdSetupFacts(householdId: number): Promise<HouseholdSetupFacts> {
  const safe = <T>(read: Promise<T>): Promise<T | null> => read.catch(() => null);
  const [hasKids, exitPin, feeds, school, recess, departures, reminders, spotify, sonos, wake, hatch] = await Promise.all([
    safe(exists(db.select({ id: familyMembersTable.id }).from(familyMembersTable)
      .where(and(eq(familyMembersTable.householdId, householdId), eq(familyMembersTable.role, "child"))).limit(1))),
    safe(exists(db.select({ id: kioskExitPinsTable.householdId }).from(kioskExitPinsTable)
      .where(eq(kioskExitPinsTable.householdId, householdId)).limit(1))),
    safe(getKioskFeedConfig(householdId)),
    safe(getSchoolCalendarSettings(householdId)),
    safe(nullIfMissingTable(db.select({ recessTime: kioskSchoolSettingsTable.recessTime, kidRecesses: kioskSchoolSettingsTable.kidRecesses })
      .from(kioskSchoolSettingsTable).where(eq(kioskSchoolSettingsTable.householdId, householdId)).limit(1))),
    safe(exists(db.select({ id: kioskDeparturesTable.id }).from(kioskDeparturesTable)
      .where(eq(kioskDeparturesTable.householdId, householdId)).limit(1))),
    safe(exists(db.select({ id: kioskRemindersTable.id }).from(kioskRemindersTable)
      .where(eq(kioskRemindersTable.householdId, householdId)).limit(1))),
    safe(exists(db.select({ id: spotifyConnectionsTable.householdId }).from(spotifyConnectionsTable)
      .where(eq(spotifyConnectionsTable.householdId, householdId)).limit(1))),
    safe(exists(db.select({ id: sonosConnectionsTable.householdId }).from(sonosConnectionsTable)
      .where(eq(sonosConnectionsTable.householdId, householdId)).limit(1))),
    safe(getWakeSettings(householdId)),
    safe(exists(db.select({ id: hatchConnectionsTable.householdId }).from(hatchConnectionsTable)
      .where(eq(hatchConnectionsTable.householdId, householdId)).limit(1))),
  ]);
  const hatchFromEnv = !!process.env.HATCH_EMAIL?.trim() && !!process.env.HATCH_PASSWORD;
  return {
    hasKids: hasKids === true,
    "exit-pin": exitPin,
    // A game schedule alone isn't a family calendar.
    calendars: feeds ? calendarsToShow(feeds.calendars).length > 0 : null,
    weather: feeds ? feeds.location !== null : null,
    "school-calendar": school && school.ready ? school.calendars.length > 0 : null,
    recess: recess === null ? null
      : !!recess[0]?.recessTime || Object.values(recess[0]?.kidRecesses ?? {}).some(times => Array.isArray(times) && times.length > 0),
    departures,
    reminders,
    spotify,
    sonos,
    "wake-name": wake ? wake.enabled && !!wake.wakeName : null,
    hatch: hatchFromEnv ? true : hatch,
  };
}
