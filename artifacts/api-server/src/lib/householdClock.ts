// The household's clock, kept apart from lib/parentAlerts.ts (which pulls in
// push, Ring, thermostats…) so small rules like the bonus-chore caps in
// lib/choreGrabs.ts can read it without that whole graph.
import { inArray } from "drizzle-orm";
import { db, householdNotificationPreferencesTable, workoutPreferencesTable } from "@workspace/db";

type Executor = Pick<typeof db, "select">;

/** The household's clock: Settings → Notifications' zone, else Workouts', else UTC. */
export async function householdZones(householdIds: number[], ex: Executor = db): Promise<Map<number, string>> {
  const zones = new Map<number, string>(householdIds.map(id => [id, "UTC"]));
  if (householdIds.length === 0) return zones;
  const [workout, notification] = await Promise.all([
    ex.select({ householdId: workoutPreferencesTable.householdId, timezone: workoutPreferencesTable.timezone })
      .from(workoutPreferencesTable).where(inArray(workoutPreferencesTable.householdId, householdIds)),
    ex.select({ householdId: householdNotificationPreferencesTable.householdId, timezone: householdNotificationPreferencesTable.timezone })
      .from(householdNotificationPreferencesTable).where(inArray(householdNotificationPreferencesTable.householdId, householdIds)),
  ]);
  for (const row of workout) if (row.timezone && row.timezone !== "UTC") zones.set(row.householdId, row.timezone);
  for (const row of notification) if (row.timezone && row.timezone !== "UTC") zones.set(row.householdId, row.timezone);
  return zones;
}
