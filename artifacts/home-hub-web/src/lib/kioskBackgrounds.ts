import type { CSSProperties } from "react";
import type { AppTheme } from "./themes";

// Built-in wall screen backgrounds, drawn with CSS so the public repo carries
// no pictures. Each has a day and a night look. Keep the ids in step with
// artifacts/api-server/src/lib/kioskBackgrounds.ts.

export type KioskPreset =
  | "sky" | "sunset" | "ocean" | "forest" | "aurora" | "lake" | "dusk"
  | "winter" | "spring" | "summer" | "fall" | "holidays";
export type KioskSeason = "winter" | "spring" | "summer" | "fall" | "holidays";
/**
 * "seasonal": winter, spring, summer, fall or holidays, picked by the screen's own date.
 * "theme": the household theme's own colours (themeBackdropStyle).
 */
export type KioskBackground = KioskPreset | "seasonal" | "theme" | "photo";

/** `size`: background-size for each layer, when a layer repeats (snow, lights). */
interface PresetLook { label: string; day: string; night: string; daySize?: string; nightSize?: string }

const MOON = "radial-gradient(circle at 78% 18%, #f5f3e7 0, #f5f3e7 3%, transparent 3.5%)";
/** Two offset layers of small dots that repeat: snow, blossoms, leaves, lights. */
const dots = (color: string, a: number, b: number) =>
  `radial-gradient(circle at 30% 40%, ${color} 0 ${a}px, transparent ${a + 0.8}px), radial-gradient(circle at 70% 80%, ${color} 0 ${b}px, transparent ${b + 0.8}px)`;
const DOT_SIZE = "73px 73px, 131px 131px";

export const KIOSK_PRESETS: Record<KioskPreset, PresetLook> = {
  sky: {
    label: "Sky",
    day: "radial-gradient(circle at 80% 15%, #fff7d6 0, transparent 28%), linear-gradient(160deg, #6fb3e8 0%, #a9cfe9 45%, #f4c69a 100%)",
    night: `${MOON}, radial-gradient(circle at 30% 110%, #7a4a7e 0, transparent 55%), linear-gradient(170deg, #0d1b3a 0%, #1f2a5c 55%, #3d2f5e 100%)`,
  },
  sunset: {
    label: "Sunset",
    day: "radial-gradient(circle at 50% 78%, #fff3c4 0, #ffd27a 10%, transparent 30%), linear-gradient(180deg, #3b4a8f 0%, #a2508f 35%, #f2735b 62%, #f9b26b 80%, #4a2c4f 100%)",
    night: "radial-gradient(circle at 50% 95%, #f28c5b 0, transparent 40%), linear-gradient(180deg, #120c2c 0%, #2b1a4f 45%, #6b2f5f 80%, #1a0f22 100%)",
  },
  ocean: {
    label: "Ocean",
    day: "radial-gradient(circle at 75% 20%, #fffbe6 0, transparent 22%), linear-gradient(180deg, #7cc4f5 0%, #bfe4fb 48%, #3aa0e0 50.5%, #1a6fb0 75%, #0d4a7d 100%)",
    night: `${MOON}, radial-gradient(ellipse 30% 25% at 78% 75%, rgb(245 243 231 / 0.25) 0, transparent 70%), linear-gradient(180deg, #08142e 0%, #142a52 48%, #0b2547 50.5%, #061a35 100%)`,
  },
  forest: {
    label: "Forest",
    day: "radial-gradient(ellipse 70% 38% at 15% 100%, #2e5e3e 60%, transparent 61%), radial-gradient(ellipse 75% 45% at 85% 100%, #3d7a50 60%, transparent 61%), radial-gradient(ellipse 90% 55% at 50% 100%, #6aa57a 60%, transparent 61%), radial-gradient(circle at 70% 18%, #fff6d8 0, transparent 22%), linear-gradient(180deg, #9fd3e6 0%, #d9efe0 60%)",
    night: `${MOON}, radial-gradient(ellipse 70% 38% at 15% 100%, #0c1f15 60%, transparent 61%), radial-gradient(ellipse 75% 45% at 85% 100%, #12291c 60%, transparent 61%), radial-gradient(ellipse 90% 55% at 50% 100%, #1b3a28 60%, transparent 61%), linear-gradient(180deg, #0a1626 0%, #1b2f3a 60%)`,
  },
  aurora: {
    label: "Aurora",
    day: "radial-gradient(ellipse 70% 40% at 30% 30%, rgb(120 230 190 / 0.7) 0, transparent 70%), radial-gradient(ellipse 60% 35% at 75% 40%, rgb(170 140 255 / 0.6) 0, transparent 70%), linear-gradient(180deg, #2c3e75 0%, #5a6fb0 55%, #c9d6f0 100%)",
    night: "radial-gradient(ellipse 70% 30% at 30% 30%, rgb(60 230 160 / 0.55) 0, transparent 70%), radial-gradient(ellipse 55% 30% at 72% 38%, rgb(150 90 255 / 0.5) 0, transparent 70%), radial-gradient(ellipse 80% 25% at 50% 22%, rgb(80 200 255 / 0.3) 0, transparent 70%), linear-gradient(180deg, #040814 0%, #0b1530 60%, #142347 100%)",
  },
  lake: {
    label: "Lake",
    day: "radial-gradient(ellipse 60% 30% at 25% 58%, #5b7a8c 60%, transparent 61%), radial-gradient(ellipse 55% 26% at 80% 58%, #6f8fa0 60%, transparent 61%), radial-gradient(circle at 70% 20%, #fffbe6 0, transparent 20%), linear-gradient(180deg, #8ec5e8 0%, #cfe6f2 55%, #7fb2cf 56%, #4f86a8 80%, #2f6283 100%)",
    night: `${MOON}, radial-gradient(ellipse 60% 30% at 25% 58%, #142536 60%, transparent 61%), radial-gradient(ellipse 55% 26% at 80% 58%, #1b3043 60%, transparent 61%), radial-gradient(ellipse 4% 25% at 78% 75%, rgb(245 243 231 / 0.22) 0, transparent 70%), linear-gradient(180deg, #0a1428 0%, #1b2d4d 55%, #0e2036 56%, #081627 100%)`,
  },
  dusk: {
    label: "Dusk",
    day: "radial-gradient(circle at 30% 70%, #ffd9a8 0, transparent 35%), linear-gradient(180deg, #5b6fb5 0%, #b58cc4 45%, #f3b6a2 75%, #fbd8b0 100%)",
    night: "radial-gradient(circle at 30% 85%, rgb(255 170 120 / 0.35) 0, transparent 40%), linear-gradient(180deg, #11122e 0%, #2c2557 50%, #573a6e 85%, #6b4566 100%)",
  },
  winter: {
    label: "Winter",
    day: `${dots("rgb(255 255 255 / 0.95)", 2, 3)}, radial-gradient(ellipse 90% 30% at 30% 100%, #ffffff 60%, transparent 61%), radial-gradient(ellipse 80% 26% at 85% 100%, #eef4fa 60%, transparent 61%), linear-gradient(180deg, #9fc3e2 0%, #d6e6f3 60%, #f4f8fc 100%)`,
    daySize: `${DOT_SIZE}, auto, auto, auto`,
    night: `${dots("rgb(255 255 255 / 0.8)", 1.5, 2.5)}, ${MOON}, radial-gradient(ellipse 90% 30% at 30% 100%, #c7d3e6 60%, transparent 61%), radial-gradient(ellipse 80% 26% at 85% 100%, #a9b8d1 60%, transparent 61%), linear-gradient(180deg, #0b1630 0%, #1d3157 60%, #2f4670 100%)`,
    nightSize: `${DOT_SIZE}, auto, auto, auto, auto`,
  },
  spring: {
    label: "Spring",
    day: `${dots("rgb(255 182 210 / 0.9)", 3, 4)}, radial-gradient(ellipse 80% 35% at 20% 100%, #7cc26e 60%, transparent 61%), radial-gradient(ellipse 80% 40% at 85% 100%, #9bd47f 60%, transparent 61%), radial-gradient(circle at 75% 18%, #fff8d9 0, transparent 22%), linear-gradient(180deg, #8fd0f0 0%, #d8f0e8 70%)`,
    daySize: `${DOT_SIZE}, auto, auto, auto, auto`,
    night: `${dots("rgb(255 182 210 / 0.45)", 2.5, 3.5)}, ${MOON}, radial-gradient(ellipse 80% 35% at 20% 100%, #1d3a24 60%, transparent 61%), radial-gradient(ellipse 80% 40% at 85% 100%, #24462b 60%, transparent 61%), linear-gradient(180deg, #0f1a33 0%, #23365a 70%)`,
    nightSize: `${DOT_SIZE}, auto, auto, auto, auto`,
  },
  summer: {
    label: "Summer",
    day: "radial-gradient(circle at 78% 16%, #fff6c2 0, #ffe066 6%, transparent 22%), linear-gradient(180deg, #3fa9f5 0%, #8fd3fb 45%, #2ec4c4 46%, #1797a8 62%, #f2d6a2 63%, #e9c58a 100%)",
    night: `${MOON}, linear-gradient(180deg, #0a1a3a 0%, #17305e 45%, #0c3346 46%, #08243a 62%, #3a3426 63%, #2a251b 100%)`,
  },
  fall: {
    label: "Fall",
    day: `${dots("rgb(214 92 38 / 0.85)", 3, 4)}, radial-gradient(ellipse 70% 38% at 15% 100%, #b5541f 60%, transparent 61%), radial-gradient(ellipse 75% 45% at 85% 100%, #d9822b 60%, transparent 61%), radial-gradient(ellipse 90% 55% at 50% 100%, #e9a23b 60%, transparent 61%), linear-gradient(180deg, #8db8d8 0%, #f1d9b5 70%)`,
    daySize: `${DOT_SIZE}, auto, auto, auto, auto`,
    night: `${dots("rgb(214 110 50 / 0.45)", 2.5, 3.5)}, ${MOON}, radial-gradient(ellipse 70% 38% at 15% 100%, #3a1d0e 60%, transparent 61%), radial-gradient(ellipse 75% 45% at 85% 100%, #4a2812 60%, transparent 61%), linear-gradient(180deg, #0d1428 0%, #2a2236 70%)`,
    nightSize: `${DOT_SIZE}, auto, auto, auto, auto`,
  },
  holidays: {
    label: "Holidays",
    day: `${dots("rgb(255 214 102 / 0.95)", 2.5, 3.5)}, radial-gradient(ellipse 90% 28% at 50% 100%, #ffffff 60%, transparent 61%), linear-gradient(180deg, #1f5c3d 0%, #2f7a50 55%, #a3283a 100%)`,
    daySize: `${DOT_SIZE}, auto, auto`,
    night: `${dots("rgb(255 214 102 / 0.95)", 2, 3)}, radial-gradient(ellipse 90% 28% at 50% 100%, #cfd8e6 60%, transparent 61%), linear-gradient(180deg, #071a12 0%, #123a26 55%, #4a1220 100%)`,
    nightSize: `${DOT_SIZE}, auto, auto`,
  },
};

/** The seasons, in the order the Settings picker shows them. */
export const KIOSK_SEASONS: KioskSeason[] = ["winter", "spring", "summer", "fall", "holidays"];

/**
 * The season for a date on the screen's own calendar (northern hemisphere):
 * holidays through December, winter to March 19, spring to June 20, summer to
 * September 21, then fall.
 */
export function seasonFor(date: Date): KioskSeason {
  const monthDay = (date.getMonth() + 1) * 100 + date.getDate();
  if (monthDay >= 1201) return "holidays";
  if (monthDay < 320) return "winter";
  if (monthDay < 621) return "spring";
  if (monthDay < 922) return "summer";
  return "fall";
}

/** The preset to draw for a saved choice ("photo" is drawn elsewhere). */
export function presetFor(background: unknown, date: Date): KioskPreset {
  if (background === "seasonal") return seasonFor(date);
  return isKioskPreset(background) ? background : "sky";
}

export const KIOSK_PRESET_IDS = Object.keys(KIOSK_PRESETS) as KioskPreset[];

export function presetStyle(preset: KioskPreset, isDay: boolean): CSSProperties {
  const look = KIOSK_PRESETS[preset] ?? KIOSK_PRESETS.sky;
  const size = isDay ? look.daySize : look.nightSize;
  return { backgroundImage: isDay ? look.day : look.night, ...(size ? { backgroundSize: size } : {}) };
}

/**
 * The "theme" background: the theme's button colour across the top (deep
 * enough for the white clock) fading into its two pastels; at night, its dark
 * page with the same colours glowing softly.
 */
export function themeBackdropStyle(theme: AppTheme, isDay: boolean): CSSProperties {
  if (isDay) {
    const t = theme.light;
    return { backgroundImage: `radial-gradient(60% 45% at 85% 85%, ${t.glowB}, transparent 70%), radial-gradient(70% 50% at 10% 70%, ${t.glowA}, transparent 70%), linear-gradient(170deg, ${t.primary} 0%, ${t.primary} 18%, ${t.glowA} 62%, ${t.glowB} 100%)` };
  }
  const t = theme.dark;
  return { backgroundImage: `radial-gradient(60% 45% at 85% 85%, ${t.glowB}, transparent 70%), radial-gradient(70% 50% at 10% 60%, ${t.glowA}, transparent 70%), linear-gradient(170deg, ${t.background}, ${t.card})` };
}

export function isKioskPreset(value: unknown): value is KioskPreset {
  return typeof value === "string" && value in KIOSK_PRESETS;
}
