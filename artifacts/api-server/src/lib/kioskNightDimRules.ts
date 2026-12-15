/**
 * Dimming the wall tablet at night (Settings → Wall screen → Dim at night):
 * the pure rules, shared by the store and the routes (test:kiosk-night-dim).
 * The level is the backlight's percent while the night clock is up; the
 * screen never goes fully dark, so the wake word, timers and alarms keep
 * working and the clock stays readable.
 */

export interface NightDimSettings {
  enabled: boolean;
  /** Backlight percent while dimmed, NIGHT_DIM_MIN–NIGHT_DIM_MAX. */
  level: number;
}

export const NIGHT_DIM_MIN = 1;
export const NIGHT_DIM_MAX = 30;
export const NIGHT_DIM_DEFAULTS: Readonly<NightDimSettings> = Object.freeze({ enabled: true, level: 8 });

/** The choices Settings offers (any whole number in range is accepted). */
export const NIGHT_DIM_CHOICES = [3, 8, 15, 25] as const;

/** A request body's {enabled, level}, or null if either is missing or wrong. */
export function parseNightDim(body: unknown): NightDimSettings | null {
  if (!body || typeof body !== "object") return null;
  const { enabled, level } = body as { enabled?: unknown; level?: unknown };
  if (typeof enabled !== "boolean") return null;
  if (typeof level !== "number" || !Number.isInteger(level) || level < NIGHT_DIM_MIN || level > NIGHT_DIM_MAX) return null;
  return { enabled, level };
}

/** A stored row (or none) as settings: a bad level falls back to the default. */
export function nightDimFromRow(row: { enabled?: unknown; level?: unknown } | null | undefined): NightDimSettings {
  if (!row) return { ...NIGHT_DIM_DEFAULTS };
  const level = typeof row.level === "number" && Number.isInteger(row.level) && row.level >= NIGHT_DIM_MIN && row.level <= NIGHT_DIM_MAX
    ? row.level : NIGHT_DIM_DEFAULTS.level;
  return { enabled: row.enabled !== false, level };
}
