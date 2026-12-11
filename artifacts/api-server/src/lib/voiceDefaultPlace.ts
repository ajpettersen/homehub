import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

// The household's default place for "play X" by voice (Settings → Voice,
// household admins only; the wall screen only reads it). Its own table, so
// a deploy before migration 0062 runs breaks nothing: no default, as before.

export const DEFAULT_PLACE_MAX = 80;

function errorCode(err: unknown): string | undefined {
  return (err as { code?: string })?.code;
}

export class DefaultPlaceNeedsMigration extends Error {}

/** A place name as a parent typed or picked it, cleaned; null to clear. */
export function cleanPlaceName(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (typeof value !== "string") return undefined;
  const clean = value.replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim();
  if (!clean) return null;
  return clean.length > DEFAULT_PLACE_MAX ? undefined : clean;
}

export async function getDefaultPlace(householdId: number): Promise<string | null> {
  try {
    const result = await db.execute(sql`SELECT default_place FROM kiosk_voice_places WHERE household_id = ${householdId}`);
    const row = (result.rows as Array<{ default_place: string | null }>)[0];
    return row?.default_place ?? null;
  } catch (err) {
    if (errorCode(err) !== "42P01") console.error("Failed to read the voice default place", errorCode(err) ?? (err as Error)?.name);
    return null;
  }
}

export async function saveDefaultPlace(householdId: number, place: string | null): Promise<void> {
  await db.execute(sql`
    INSERT INTO kiosk_voice_places (household_id, default_place, updated_at)
    VALUES (${householdId}, ${place}, now())
    ON CONFLICT (household_id) DO UPDATE SET default_place = EXCLUDED.default_place, updated_at = now()`)
    .catch(err => {
      if (errorCode(err) === "42P01") throw new DefaultPlaceNeedsMigration("Migration 0062 hasn't been applied");
      throw err;
    });
}
