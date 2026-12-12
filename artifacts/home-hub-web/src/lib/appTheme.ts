// The app's colours (Settings → Account → Look & feel). Each browser keeps its
// own choice, like light and dark. Accents replace the orange buttons, links
// and highlights (`--primary`, `--ring`); surfaces tint the page and cards.
// Per-person colours (calendars, avatars) are separate and never change here.

export interface Accent { id: string; label: string; hsl: string; /** Text on the accent. */ foreground: string }

const WHITE = "0 0% 100%";
const INK = "20 20% 14%";

export const ACCENTS: Accent[] = [
  { id: "terracotta", label: "Terracotta", hsl: "15 70% 50%", foreground: WHITE },
  { id: "coral", label: "Coral", hsl: "4 74% 56%", foreground: WHITE },
  { id: "rose", label: "Rose", hsl: "340 68% 52%", foreground: WHITE },
  { id: "berry", label: "Berry", hsl: "322 55% 45%", foreground: WHITE },
  { id: "plum", label: "Plum", hsl: "282 42% 48%", foreground: WHITE },
  { id: "violet", label: "Violet", hsl: "258 58% 58%", foreground: WHITE },
  { id: "indigo", label: "Indigo", hsl: "232 52% 52%", foreground: WHITE },
  { id: "blue", label: "Blue", hsl: "212 78% 48%", foreground: WHITE },
  { id: "sky", label: "Sky", hsl: "199 82% 40%", foreground: WHITE },
  { id: "teal", label: "Teal", hsl: "178 64% 33%", foreground: WHITE },
  { id: "green", label: "Green", hsl: "150 50% 36%", foreground: WHITE },
  { id: "olive", label: "Olive", hsl: "78 38% 38%", foreground: WHITE },
  { id: "amber", label: "Amber", hsl: "38 92% 50%", foreground: INK },
  { id: "gold", label: "Gold", hsl: "46 88% 52%", foreground: INK },
  { id: "slate", label: "Slate", hsl: "215 22% 42%", foreground: WHITE },
  { id: "graphite", label: "Graphite", hsl: "24 8% 30%", foreground: WHITE },
];
export const DEFAULT_ACCENT = "terracotta";

export type Surface = "warm" | "neutral" | "cool";
export const SURFACES: { id: Surface; label: string; description: string; light: string; dark: string }[] = [
  { id: "warm", label: "Warm", description: "Cream and stone", light: "40 33% 98%", dark: "20 20% 15%" },
  { id: "neutral", label: "Neutral", description: "Plain grey", light: "0 0% 98%", dark: "0 0% 13%" },
  { id: "cool", label: "Cool", description: "A hint of blue", light: "214 33% 98%", dark: "220 22% 14%" },
];

export function accentById(id: string | null | undefined): Accent {
  return ACCENTS.find(accent => accent.id === id) ?? ACCENTS[0];
}

/** Sets the accent on the page; `.dark` leaves `--primary` alone, so this covers both. */
export function applyAccent(root: HTMLElement, id: string): void {
  const accent = accentById(id);
  root.style.setProperty("--primary", accent.hsl);
  root.style.setProperty("--ring", accent.hsl);
  root.style.setProperty("--primary-foreground", accent.foreground);
}
