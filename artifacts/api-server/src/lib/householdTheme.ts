// The household's colour theme (Settings → Look & feel), shared by the app
// and the wall screen. The colours themselves live in the web app
// (home-hub-web src/lib/themes.ts); the server only keeps which one, from
// this list. Keep the two lists in step (the web test checks).
// Pure: no database, so tests can import it.

export const THEME_IDS = [
  "cotton-candy", "sherbet", "mint-lilac", "sunny-pastel", "ocean-pastel",
  "sage", "slate-mist", "classic",
] as const;

export type ThemeId = typeof THEME_IDS[number];

export const DEFAULT_THEME_ID = "cotton-candy";

export function isThemeId(value: unknown): value is ThemeId {
  return typeof value === "string" && (THEME_IDS as readonly string[]).includes(value);
}
