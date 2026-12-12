// The app's page background (Settings → Look & feel → Background), on this
// device only. "theme" keeps the theme's own colour with its soft wash across
// the top; the others are plain. Every plain colour is very light so the
// theme's text keeps its contrast (test/themes.test.mjs checks each one). In
// dark mode every choice but "theme" is the theme's own plain dark colour:
// a white page at night isn't what anyone wants.

export type AppBackground = "theme" | "plain" | "white" | "cream" | "mist" | "sky" | "blush" | "mint";

export interface AppBackgroundOption {
  id: AppBackground;
  label: string;
  /** The page colour in light mode; none means the theme's own background. */
  hex?: string;
}

export const APP_BACKGROUNDS: AppBackgroundOption[] = [
  { id: "theme", label: "Theme" },
  { id: "plain", label: "Plain" },
  { id: "white", label: "White", hex: "#FFFFFF" },
  { id: "cream", label: "Cream", hex: "#FBF7EF" },
  { id: "mist", label: "Grey", hex: "#F7F8F9" },
  { id: "sky", label: "Sky", hex: "#F3F8FD" },
  { id: "blush", label: "Blush", hex: "#FDF6F7" },
  { id: "mint", label: "Mint", hex: "#F3FAF6" },
];

export const APP_BACKGROUND_IDS = APP_BACKGROUNDS.map(option => option.id);

export function appBackgroundById(id: string | undefined): AppBackgroundOption {
  return APP_BACKGROUNDS.find(option => option.id === id) ?? APP_BACKGROUNDS[0];
}
