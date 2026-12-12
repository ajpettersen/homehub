// The household's "Family" colour: calendar events that are for everyone
// show once in it, instead of as every person's colour at once. Stored in
// household_family_settings (migration 0072); until that's applied, or
// before a parent picks one, the default is used.

import { sql } from "drizzle-orm";
import { db } from "@workspace/db";

export const DEFAULT_FAMILY_COLOR = "#1E3A5F";
export const HEX_COLOR = /^#[0-9A-Fa-f]{6}$/;

export class FamilyColorNeedsMigration extends Error {}

function errorCode(err: unknown): string | undefined {
  const value = err as { code?: string; cause?: { code?: string } };
  return value?.code ?? value?.cause?.code;
}

export async function getFamilyColor(householdId: number): Promise<string> {
  try {
    const result = await db.execute(sql`SELECT family_color FROM household_family_settings WHERE household_id = ${householdId}`);
    const color = (result.rows[0] as { family_color?: string } | undefined)?.family_color;
    return color && HEX_COLOR.test(color) ? color : DEFAULT_FAMILY_COLOR;
  } catch (err) {
    if (errorCode(err) === "42P01") return DEFAULT_FAMILY_COLOR;
    throw err;
  }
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
