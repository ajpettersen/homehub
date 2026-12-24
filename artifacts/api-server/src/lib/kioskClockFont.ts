/**
 * The wall screen's font (Settings → Wall screen → Font; it was "Clock font"
 * until 2026-12-23, when it grew from the clocks to all the wall screen's
 * lettering). The
 * owner found the old serif clock's 3s hard to read (2026-12-16), so the
 * clocks and countdowns use one of a few bundled, open-licensed faces with
 * unmistakable digits. The faces live in the web app
 * (home-hub-web/src/lib/kioskClockFonts.ts, the same ids); the server only
 * stores and hands back the id. Migration 0128, `kiosk_clock_fonts`.
 */
import { db } from "@workspace/db";
import { sql } from "drizzle-orm";

export const CLOCK_FONTS = ["block", "tall", "clear", "rounded"] as const;
export type ClockFont = typeof CLOCK_FONTS[number];
/** No row: Archivo Black, the most legible block face (not the old serif). */
export const DEFAULT_CLOCK_FONT: ClockFont = "block";

/** Thrown when saving before migration 0128 has been applied. */
export class ClockFontNeedsMigration extends Error {}

export function parseClockFont(value: unknown): ClockFont | null {
  return typeof value === "string" && (CLOCK_FONTS as readonly string[]).includes(value) ? value as ClockFont : null;
}

function errorCode(err: unknown): string | undefined {
  const found = err as { code?: string; cause?: { code?: string } } | null;
  return found?.code ?? found?.cause?.code;
}

/** The household's clock font. Before 0128 (or on a failed read) the default. */
export async function getClockFont(householdId: number): Promise<ClockFont> {
  try {
    const result = await db.execute(sql`SELECT "font" FROM "kiosk_clock_fonts" WHERE "household_id" = ${householdId}`);
    return parseClockFont((result.rows[0] as { font?: unknown } | undefined)?.font) ?? DEFAULT_CLOCK_FONT;
  } catch (err) {
    if (errorCode(err) !== "42P01") console.error("Failed to read the wall screen clock font", errorCode(err) ?? (err as Error)?.name);
    return DEFAULT_CLOCK_FONT;
  }
}

export async function saveClockFont(householdId: number, font: ClockFont): Promise<void> {
  try {
    await db.execute(sql`
      INSERT INTO "kiosk_clock_fonts" ("household_id", "font", "updated_at")
      VALUES (${householdId}, ${font}, now())
      ON CONFLICT ("household_id") DO UPDATE SET "font" = EXCLUDED."font", "updated_at" = now()`);
  } catch (err) {
    if (errorCode(err) === "42P01") throw new ClockFontNeedsMigration("Migration 0128 hasn't been applied");
    throw err;
  }
}
