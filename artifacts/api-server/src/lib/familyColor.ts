// The household's "Family" colour: calendar events that are for everyone
// show once in it, instead of as every person's colour at once. It follows
// the household theme's own `family` colour (lib/householdTheme.ts) until a
// parent picks one in Settings → Family colours; that choice is stored in
// household_family_settings (migration 0072). "Use the theme's" deletes it.

import { sql } from "drizzle-orm";
import { db } from "@workspace/db";
import { THEME_FAMILY_COLORS } from "./householdTheme";
import { getHouseholdTheme } from "./householdThemeSettings";

export const HEX_COLOR = /^#[0-9A-Fa-f]{6}$/;

export class FamilyColorNeedsMigration extends Error {}

export interface FamilyColor {
  color: string;
  /** The theme's own Family colour, shown when the parent hasn't picked one. */
  themeColor: string;
  /** True when a parent picked it; false when it follows the theme. */
  chosen: boolean;
}

function errorCode(err: unknown): string | undefined {
  const value = err as { code?: string; cause?: { code?: string } };
  return value?.code ?? value?.cause?.code;
}

async function savedFamilyColor(householdId: number): Promise<string | null> {
  try {
    const result = await db.execute(sql`SELECT family_color FROM household_family_settings WHERE household_id = ${householdId}`);
    const color = (result.rows[0] as { family_color?: string } | undefined)?.family_color;
    return color && HEX_COLOR.test(color) ? color : null;
  } catch (err) {
    if (errorCode(err) === "42P01") return null;
    throw err;
  }
}

export async function getFamilyColorSetting(householdId: number): Promise<FamilyColor> {
  const [saved, theme] = await Promise.all([savedFamilyColor(householdId), getHouseholdTheme(householdId)]);
  const themeColor = THEME_FAMILY_COLORS[theme];
  return { color: saved ?? themeColor, themeColor, chosen: saved !== null };
}

export async function getFamilyColor(householdId: number): Promise<string> {
  return (await getFamilyColorSetting(householdId)).color;
}

export async function saveFamilyColor(householdId: number, color: string): Promise<void> {
  if (!HEX_COLOR.test(color)) throw new Error("Not a colour");
  try {
    await db.execute(sql`
      INSERT INTO household_family_settings (household_id, family_color, updated_at)
      VALUES (${householdId}, ${color.toUpperCase()}, now())
      ON CONFLICT (household_id) DO UPDATE SET family_color = EXCLUDED.family_color, updated_at = now()`);
  } catch (err) {
    if (errorCode(err) === "42P01") throw new FamilyColorNeedsMigration();
    throw err;
  }
}

/** Back to following the theme. */
export async function clearFamilyColor(householdId: number): Promise<void> {
  try {
    await db.execute(sql`DELETE FROM household_family_settings WHERE household_id = ${householdId}`);
  } catch (err) {
    if (errorCode(err) !== "42P01") throw err;
  }
}
