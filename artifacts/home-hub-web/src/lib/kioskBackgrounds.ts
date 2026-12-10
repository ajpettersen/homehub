import type { CSSProperties } from "react";

// Built-in wall screen backgrounds, drawn with CSS so the public repo carries
// no pictures. Each has a day and a night look. Keep the ids in step with
// artifacts/api-server/src/lib/kioskBackgrounds.ts.

export type KioskPreset = "sky" | "sunset" | "ocean" | "forest" | "aurora";
export type KioskBackground = KioskPreset | "photo";

interface PresetLook { label: string; day: string; night: string }

const MOON = "radial-gradient(circle at 78% 18%, #f5f3e7 0, #f5f3e7 3%, transparent 3.5%)";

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
};

export const KIOSK_PRESET_IDS = Object.keys(KIOSK_PRESETS) as KioskPreset[];

export function presetStyle(preset: KioskPreset, isDay: boolean): CSSProperties {
  const look = KIOSK_PRESETS[preset] ?? KIOSK_PRESETS.sky;
  return { backgroundImage: isDay ? look.day : look.night };
}

export function isKioskPreset(value: unknown): value is KioskPreset {
  return typeof value === "string" && value in KIOSK_PRESETS;
}
