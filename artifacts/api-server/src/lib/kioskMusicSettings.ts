import { db, kioskMusicSettingsTable } from "@workspace/db";
import { eq } from "drizzle-orm";

/**
 * Whether music search and playback may include songs Spotify marks explicit.
 * Off unless a household admin turned it on. If the setting can't be read
 * (before migration 0050, or a database hiccup) it stays off: kid-safe.
 */
export async function getAllowExplicit(householdId: number): Promise<boolean> {
  const row = await db.select({ allowExplicit: kioskMusicSettingsTable.allowExplicit })
    .from(kioskMusicSettingsTable).where(eq(kioskMusicSettingsTable.householdId, householdId))
    .then(rows => rows[0] ?? null)
    .catch(err => {
      // (Not the shared logger: importing it here would start pino's worker in unit tests.)
      const code = (err as { code?: string })?.code;
      if (code !== "42P01") console.error("Failed to read music settings", code ?? (err as Error)?.message);
      return null;
    });
  return row?.allowExplicit ?? false;
}

export async function saveAllowExplicit(householdId: number, allowExplicit: boolean): Promise<void> {
  const updatedAt = new Date();
  await db.insert(kioskMusicSettingsTable)
    .values({ householdId, allowExplicit, updatedAt })
    .onConflictDoUpdate({ target: kioskMusicSettingsTable.householdId, set: { allowExplicit, updatedAt } });
}
