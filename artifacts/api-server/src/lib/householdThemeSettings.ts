import { db, householdThemesTable } from "@workspace/db";
import { eq } from "drizzle-orm";

import { DEFAULT_THEME_ID, isThemeId, type ThemeId } from "./householdTheme";

export { DEFAULT_THEME_ID, THEME_IDS, isThemeId, type ThemeId } from "./householdTheme";

export class HouseholdThemeNeedsMigration extends Error {}

function errorCode(err: unknown): string | undefined {
  return (err as { code?: string })?.code;
}

/** The household's theme; the default (a pastel) until one is picked or before migration 0073. */
export async function getHouseholdTheme(householdId: number): Promise<ThemeId> {
  const row = await db.select().from(householdThemesTable)
    .where(eq(householdThemesTable.householdId, householdId))
    .then(rows => rows[0] ?? null)
    .catch(err => {
      if (errorCode(err) !== "42P01") console.error("Failed to read the household theme", errorCode(err) ?? (err as Error)?.name);
      return null;
    });
  return isThemeId(row?.theme) ? row.theme : DEFAULT_THEME_ID;
}

export async function saveHouseholdTheme(householdId: number, theme: ThemeId): Promise<void> {
  const values = { theme, updatedAt: new Date() };
  await db.insert(householdThemesTable)
    .values({ householdId, ...values })
    .onConflictDoUpdate({ target: householdThemesTable.householdId, set: values })
    .catch(err => {
      if (errorCode(err) === "42P01") throw new HouseholdThemeNeedsMigration("Migration 0073 hasn't been applied");
      throw err;
    });
}
