// When the wall screen is light or dark. The screen decides the moment itself
// (sunset and sunrise come with its weather); this only says which rule.

export const KIOSK_THEME_MODES = ["auto", "light", "dark", "custom"] as const;
export type KioskThemeMode = typeof KIOSK_THEME_MODES[number];

export interface KioskDisplaySettings {
  themeMode: KioskThemeMode;
  /** "HH:MM", only for "custom". */
  darkFrom: string | null;
  darkUntil: string | null;
}

export const DISPLAY_DEFAULTS: KioskDisplaySettings = { themeMode: "auto", darkFrom: null, darkUntil: null };
/** Filled in when someone picks "custom" without times. */
export const CUSTOM_DEFAULTS = { darkFrom: "19:00", darkUntil: "07:00" };

export function isThemeMode(value: unknown): value is KioskThemeMode {
  return typeof value === "string" && (KIOSK_THEME_MODES as readonly string[]).includes(value);
}

function clock(value: unknown): string | null {
  return typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value) ? value : null;
}

/** A saved row (or a request body) as settings, or null if it isn't valid. */
export function parseDisplaySettings(value: { themeMode?: unknown; darkFrom?: unknown; darkUntil?: unknown } | null | undefined): KioskDisplaySettings | null {
  if (!value || !isThemeMode(value.themeMode)) return null;
  if (value.themeMode !== "custom") return { themeMode: value.themeMode, darkFrom: null, darkUntil: null };
  const darkFrom = clock(value.darkFrom);
  const darkUntil = clock(value.darkUntil);
  if (!darkFrom || !darkUntil || darkFrom === darkUntil) return null;
  return { themeMode: "custom", darkFrom, darkUntil };
}
