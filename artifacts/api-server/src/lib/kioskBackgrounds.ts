// The wall screen's background: a built-in preset (drawn by the screen in
// CSS, so no image files) or the household's own photo. Keep the names in
// step with artifacts/home-hub-web/src/lib/kioskBackgrounds.ts.

export const KIOSK_PRESET_BACKGROUNDS = [
  "sky", "sunset", "ocean", "forest", "aurora", "lake", "dusk",
  "winter", "spring", "summer", "fall", "holidays",
] as const;
/**
 * "seasonal": the screen picks winter, spring, summer, fall or holidays by its own date.
 * "theme": drawn from the household's colour theme (Settings → Look & feel).
 */
export type KioskBackground = typeof KIOSK_PRESET_BACKGROUNDS[number] | "seasonal" | "theme" | "photo";

export function isKioskBackground(value: unknown): value is KioskBackground {
  return value === "photo" || value === "seasonal" || value === "theme" || (KIOSK_PRESET_BACKGROUNDS as readonly unknown[]).includes(value);
}

/**
 * What the screen should show. Households that uploaded a photo before
 * presets existed have no saved choice, so they keep their photo; everyone
 * else gets the household theme's own background, so the screen wears the
 * theme picked in Settings → Look & feel unless someone chose otherwise.
 */
export function resolveKioskBackground(saved: string | null | undefined, hasPhoto: boolean): KioskBackground {
  if (saved === "photo") return hasPhoto ? "photo" : "theme";
  if (isKioskBackground(saved)) return saved;
  return hasPhoto ? "photo" : "theme";
}
