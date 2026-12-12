// Household colour themes (Settings → Account → Look & feel). One choice per
// household, stored on the server (`household_themes`), so the app and the
// wall screen look the same everywhere. Each theme sets the page, cards,
// buttons, text and a matching set of person colours. Light or dark is still
// each browser's own choice; the wall screen follows its Light & dark rule.
//
// Every text pairing below is checked to read at 4.5:1 (WCAG AA) in light and
// dark (test/themes.test.mjs). Keep it passing when you add or tweak a theme,
// and add the theme's id to the server's list (api-server lib/householdTheme.ts).

import type { PaletteColor } from "./personColors";

export interface ThemeTokens {
  /** The page. */
  background: string;
  /** Cards, sidebar and sheets. */
  card: string;
  /** Body text, on the page and on cards. */
  foreground: string;
  /** Quiet fills (chips, tracks, hover). */
  muted: string;
  /** Secondary text; also read on `muted`. */
  mutedForeground: string;
  border: string;
  /** Buttons, links, the active tab. Also used as text, so it reads on the page and cards. */
  primary: string;
  primaryForeground: string;
  secondary: string;
  secondaryForeground: string;
  accent: string;
  accentForeground: string;
  /** Two soft colours washed across the top of the page (decoration only). */
  glowA: string;
  glowB: string;
}

export interface AppTheme {
  id: string;
  name: string;
  description: string;
  mood: "pastel" | "calm";
  light: ThemeTokens;
  dark: ThemeTokens;
  /** Person colours that go with the theme ("Use theme's person colours" hands them out in order). */
  people: PaletteColor[];
  /** The colour for things that are everyone's (the whole family), next to the people's. */
  family: PaletteColor;
}

export const THEMES: AppTheme[] = [
  {
    id: "cotton-candy",
    name: "Cotton Candy",
    description: "Pink and baby blue",
    mood: "pastel",
    light: {
      background: "#FFF4FA", card: "#FFFFFF", foreground: "#3B1F35", muted: "#FCE7F3", mutedForeground: "#76506B", border: "#F6CFE4",
      primary: "#B0225A", primaryForeground: "#FFFFFF", secondary: "#CDE8FF", secondaryForeground: "#1E3A5F", accent: "#EBDDFF", accentForeground: "#4C1D95",
      glowA: "#FBCFE8", glowB: "#BAE6FD",
    },
    dark: {
      background: "#1E1322", card: "#291A2F", foreground: "#FCEFF7", muted: "#3A2741", mutedForeground: "#DABBD1", border: "#4B3352",
      primary: "#F9A8D4", primaryForeground: "#3B0A24", secondary: "#1E3A5F", secondaryForeground: "#DBEAFE", accent: "#3B2466", accentForeground: "#EDE4FF",
      glowA: "#831843", glowB: "#0C4A6E",
    },
    people: [
      { hex: "#F9A8D4", name: "Bubblegum" }, { hex: "#93C5FD", name: "Baby blue" }, { hex: "#C4B5FD", name: "Lavender" }, { hex: "#FDBA74", name: "Peach" },
      { hex: "#86EFAC", name: "Spearmint" }, { hex: "#FDE047", name: "Lemon" }, { hex: "#67E8F9", name: "Aqua" }, { hex: "#FCA5A5", name: "Strawberry" },
    ],
    family: { hex: "#F0ABFC", name: "Orchid" },
  },
  {
    id: "sherbet",
    name: "Sherbet",
    description: "Raspberry, orange and lemon",
    mood: "pastel",
    light: {
      background: "#FFF6EC", card: "#FFFFFF", foreground: "#431A0C", muted: "#FFEAD5", mutedForeground: "#7C4A32", border: "#FBD5B0",
      primary: "#AE2742", primaryForeground: "#FFFFFF", secondary: "#FFD6DC", secondaryForeground: "#881337", accent: "#FDEB9C", accentForeground: "#713F12",
      glowA: "#FDBA74", glowB: "#FDA4AF",
    },
    dark: {
      background: "#22140F", card: "#2E1C15", foreground: "#FFF1E6", muted: "#3F281E", mutedForeground: "#E6C2AB", border: "#553628",
      primary: "#FDA4AF", primaryForeground: "#4C0519", secondary: "#5A2A12", secondaryForeground: "#FFE4CC", accent: "#4A3A0C", accentForeground: "#FEF3C7",
      glowA: "#9A3412", glowB: "#9F1239",
    },
    people: [
      { hex: "#FDA4AF", name: "Raspberry" }, { hex: "#FDBA74", name: "Peach" }, { hex: "#FDE047", name: "Lemon" }, { hex: "#BEF264", name: "Lime" },
      { hex: "#F9A8D4", name: "Bubblegum" }, { hex: "#FCD34D", name: "Mango" }, { hex: "#A5B4FC", name: "Periwinkle" }, { hex: "#5EEAD4", name: "Seafoam" },
    ],
    family: { hex: "#FED7AA", name: "Apricot" },
  },
  {
    id: "mint-lilac",
    name: "Mint & Lilac",
    description: "Fresh mint with lilac",
    mood: "pastel",
    light: {
      background: "#F2FBF6", card: "#FFFFFF", foreground: "#1F2E2A", muted: "#E0F5EA", mutedForeground: "#4D6660", border: "#C7EAD8",
      primary: "#7238DA", primaryForeground: "#FFFFFF", secondary: "#BFF2DA", secondaryForeground: "#064E3B", accent: "#E6DBFF", accentForeground: "#4C1D95",
      glowA: "#A7F3D0", glowB: "#DDD6FE",
    },
    dark: {
      background: "#11201B", card: "#192B25", foreground: "#EAFBF3", muted: "#223A31", mutedForeground: "#A9D0C1", border: "#2F4B41",
      primary: "#C4B5FD", primaryForeground: "#2E1065", secondary: "#0F4636", secondaryForeground: "#D1FAE5", accent: "#3A2766", accentForeground: "#EDE4FF",
      glowA: "#065F46", glowB: "#4C1D95",
    },
    people: [
      { hex: "#86EFAC", name: "Spearmint" }, { hex: "#C4B5FD", name: "Lavender" }, { hex: "#99F6E4", name: "Pistachio" }, { hex: "#F0ABFC", name: "Orchid" },
      { hex: "#93C5FD", name: "Baby blue" }, { hex: "#FDE047", name: "Lemon" }, { hex: "#FDA4AF", name: "Raspberry" }, { hex: "#FDBA74", name: "Peach" },
    ],
    family: { hex: "#BBF7D0", name: "Honeydew" },
  },
  {
    id: "sunny-pastel",
    name: "Sunny Pastel",
    description: "Butter yellow and sky",
    mood: "pastel",
    light: {
      background: "#FFFCEA", card: "#FFFFFF", foreground: "#3A2E05", muted: "#FEF4C4", mutedForeground: "#6B5A1E", border: "#F6E3A1",
      primary: "#A23A0B", primaryForeground: "#FFFFFF", secondary: "#CDEBFE", secondaryForeground: "#0C4A6E", accent: "#FDE68A", accentForeground: "#713F12",
      glowA: "#FDE68A", glowB: "#BAE6FD",
    },
    dark: {
      background: "#1F1A09", card: "#2A2410", foreground: "#FFF9E0", muted: "#3B3317", mutedForeground: "#E2D39C", border: "#4F4422",
      primary: "#FCD34D", primaryForeground: "#3A2A00", secondary: "#0C3A57", secondaryForeground: "#E0F2FE", accent: "#4A3A0C", accentForeground: "#FEF3C7",
      glowA: "#854D0E", glowB: "#075985",
    },
    people: [
      { hex: "#FDE047", name: "Lemon" }, { hex: "#7DD3FC", name: "Pastel sky" }, { hex: "#FDBA74", name: "Peach" }, { hex: "#86EFAC", name: "Spearmint" },
      { hex: "#F9A8D4", name: "Bubblegum" }, { hex: "#C4B5FD", name: "Lavender" }, { hex: "#FCA5A5", name: "Strawberry" }, { hex: "#5EEAD4", name: "Seafoam" },
    ],
    family: { hex: "#FEF08A", name: "Butter" },
  },
  {
    id: "ocean-pastel",
    name: "Ocean Pastel",
    description: "Aqua and periwinkle",
    mood: "pastel",
    light: {
      background: "#F0F9FF", card: "#FFFFFF", foreground: "#0F2A3D", muted: "#DFF1FC", mutedForeground: "#44637A", border: "#C5E3F4",
      primary: "#09627B", primaryForeground: "#FFFFFF", secondary: "#D6DCFF", secondaryForeground: "#312E81", accent: "#B4F1F8", accentForeground: "#164E63",
      glowA: "#A5F3FC", glowB: "#C7D2FE",
    },
    dark: {
      background: "#0C1A25", card: "#122533", foreground: "#E6F6FF", muted: "#1B3346", mutedForeground: "#A0C5DA", border: "#25435A",
      primary: "#67E8F9", primaryForeground: "#083344", secondary: "#2A2A6B", secondaryForeground: "#E0E7FF", accent: "#0F4650", accentForeground: "#CFFAFE",
      glowA: "#155E75", glowB: "#3730A3",
    },
    people: [
      { hex: "#67E8F9", name: "Aqua" }, { hex: "#A5B4FC", name: "Periwinkle" }, { hex: "#5EEAD4", name: "Seafoam" }, { hex: "#93C5FD", name: "Baby blue" },
      { hex: "#C4B5FD", name: "Lavender" }, { hex: "#FDE047", name: "Lemon" }, { hex: "#FDA4AF", name: "Raspberry" }, { hex: "#86EFAC", name: "Spearmint" },
    ],
    family: { hex: "#BAE6FD", name: "Mist" },
  },
  {
    id: "sage",
    name: "Sage",
    description: "Calm greens and linen",
    mood: "calm",
    light: {
      background: "#F6F8F3", card: "#FFFFFF", foreground: "#1F2A1F", muted: "#E9EFE4", mutedForeground: "#53604D", border: "#D7E0D0",
      primary: "#356D50", primaryForeground: "#FFFFFF", secondary: "#DCE8D5", secondaryForeground: "#2F4A2F", accent: "#EEE3CB", accentForeground: "#4A3A1A",
      glowA: "#D9E7CF", glowB: "#EFE6D3",
    },
    dark: {
      background: "#151A15", card: "#1D241D", foreground: "#EEF3EA", muted: "#283126", mutedForeground: "#B3C0AC", border: "#35412F",
      primary: "#9FD4B2", primaryForeground: "#0E2A1A", secondary: "#2C3E2A", secondaryForeground: "#E3EEDD", accent: "#4A3D22", accentForeground: "#F3E9D2",
      glowA: "#2F4A2F", glowB: "#4A3A1A",
    },
    people: [
      { hex: "#2D6A4F", name: "Forest" }, { hex: "#C1440E", name: "Rust" }, { hex: "#1D4ED8", name: "Royal blue" }, { hex: "#6D28D9", name: "Grape" },
      { hex: "#B91C1C", name: "Cherry" }, { hex: "#0F766E", name: "Deep teal" }, { hex: "#795548", name: "Cocoa" }, { hex: "#546E7A", name: "Slate" },
    ],
    family: { hex: "#3F6212", name: "Olive" },
  },
  {
    id: "slate-mist",
    name: "Slate Mist",
    description: "Cool greys and blue",
    mood: "calm",
    light: {
      background: "#F4F6F9", card: "#FFFFFF", foreground: "#1E2633", muted: "#E7EBF1", mutedForeground: "#525F72", border: "#D6DCE6",
      primary: "#3A5A8C", primaryForeground: "#FFFFFF", secondary: "#DCE4F0", secondaryForeground: "#2A3A55", accent: "#E6E0F2", accentForeground: "#3B2F5C",
      glowA: "#DCE4F0", glowB: "#E6E0F2",
    },
    dark: {
      background: "#13171F", card: "#1A202A", foreground: "#EEF1F6", muted: "#252C38", mutedForeground: "#AAB5C5", border: "#303847",
      primary: "#A8C1E8", primaryForeground: "#0F1D33", secondary: "#2B3950", secondaryForeground: "#E2E8F2", accent: "#352D4F", accentForeground: "#ECE6F7",
      glowA: "#1E3A5F", glowB: "#3B2F5C",
    },
    people: [
      { hex: "#1D4ED8", name: "Royal blue" }, { hex: "#0F766E", name: "Deep teal" }, { hex: "#6D28D9", name: "Grape" }, { hex: "#C2185B", name: "Hot pink" },
      { hex: "#C1440E", name: "Rust" }, { hex: "#2D6A4F", name: "Forest" }, { hex: "#1E3A5F", name: "Navy" }, { hex: "#795548", name: "Cocoa" },
    ],
    family: { hex: "#546E7A", name: "Slate" },
  },
  {
    id: "classic",
    name: "Classic warm",
    description: "HomeHub's original cream and terracotta",
    mood: "calm",
    light: {
      background: "#FBF9F5", card: "#FFFFFF", foreground: "#3D2F29", muted: "#EEEAE0", mutedForeground: "#6B5A52", border: "#E3D9CE",
      primary: "#AA401C", primaryForeground: "#FFFFFF", secondary: "#DDE8D9", secondaryForeground: "#2F4A2A", accent: "#F5D77A", accentForeground: "#3D2F29",
      glowA: "#F3E3CF", glowB: "#E9EFE0",
    },
    dark: {
      background: "#2E2620", card: "#382E27", foreground: "#F8F5EF", muted: "#463A33", mutedForeground: "#CDBFAE", border: "#4A3D35",
      primary: "#F5A688", primaryForeground: "#2E1206", secondary: "#2F4229", secondaryForeground: "#E2EEDC", accent: "#5A4A1A", accentForeground: "#FBF0CC",
      glowA: "#5A3A28", glowB: "#3A4A30",
    },
    people: [
      { hex: "#C1440E", name: "Rust" }, { hex: "#2D6A4F", name: "Forest" }, { hex: "#E07B39", name: "Tangerine" }, { hex: "#4A90D9", name: "Sky blue" },
      { hex: "#9B59B6", name: "Amethyst" }, { hex: "#C2185B", name: "Hot pink" }, { hex: "#F39C12", name: "Marigold" }, { hex: "#1ABC9C", name: "Turquoise" },
    ],
    family: { hex: "#795548", name: "Cocoa" },
  },
];

export const DEFAULT_THEME_ID = "cotton-candy";

/** Red for delete and errors; the same in every theme. */
export const DESTRUCTIVE = {
  light: { destructive: "#C62828", destructiveForeground: "#FFFFFF" },
  dark: { destructive: "#F87171", destructiveForeground: "#2B0A0A" },
};

export function themeById(id: string | null | undefined): AppTheme {
  return THEMES.find(theme => theme.id === id) ?? THEMES.find(theme => theme.id === DEFAULT_THEME_ID)!;
}

/** "#RRGGBB" as the "H S% L%" triple the CSS variables hold (index.css wraps them in hsl()). */
export function hslTriple(hex: string): string {
  const n = parseInt(hex.slice(1), 16);
  const [r, g, b] = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(value => value / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  let h = 0;
  let s = 0;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
    h *= 60;
  }
  const round = (value: number) => Math.round(value * 10) / 10;
  return `${round(h)} ${round(s * 100)}% ${round(l * 100)}%`;
}

function vars(tokens: ThemeTokens, destructive: { destructive: string; destructiveForeground: string }): string {
  const t = { ...tokens, ...destructive };
  const lines: Array<[string, string]> = [
    ["background", t.background], ["foreground", t.foreground],
    ["card", t.card], ["card-foreground", t.foreground], ["card-border", t.border],
    ["border", t.border], ["input", t.border], ["ring", t.primary],
    ["muted", t.muted], ["muted-foreground", t.mutedForeground],
    ["primary", t.primary], ["primary-foreground", t.primaryForeground],
    ["secondary", t.secondary], ["secondary-foreground", t.secondaryForeground],
    ["accent", t.accent], ["accent-foreground", t.accentForeground],
    ["destructive", t.destructive], ["destructive-foreground", t.destructiveForeground],
    ["glow-a", t.glowA], ["glow-b", t.glowB],
  ];
  return lines.map(([name, hex]) => `--${name}: ${hslTriple(hex)};`).join(" ");
}

/** The theme as CSS: light on the page, dark wherever `.dark` is (the page or the wall screen's root). */
export function themeCss(theme: AppTheme): string {
  return `:root[data-theme] { ${vars(theme.light, DESTRUCTIVE.light)} }\n`
    + `:root[data-theme].dark, :root[data-theme] .dark { ${vars(theme.dark, DESTRUCTIVE.dark)} }`;
}

const STYLE_ID = "homehub-theme";
const CACHE_KEY = "homehub-theme";
/** Read by index.html's inline splash script: keep the two in step. */
const SPLASH_KEY = "homehub-splash";

/** Puts the theme on the page, and remembers it so the next load starts in it (no flash). */
export function applyTheme(id: string | null | undefined): AppTheme {
  const theme = themeById(id);
  let style = document.getElementById(STYLE_ID) as HTMLStyleElement | null;
  if (!style) {
    style = document.createElement("style");
    style.id = STYLE_ID;
    document.head.appendChild(style);
  }
  const css = themeCss(theme);
  if (style.textContent !== css) style.textContent = css;
  document.documentElement.dataset.theme = theme.id;
  try {
    window.localStorage.setItem(CACHE_KEY, theme.id);
    // The colours index.html's splash needs before any script or CSS loads.
    const pick = (t: ThemeTokens) => [t.background, t.foreground, t.primary, t.primaryForeground, t.glowA, t.glowB, t.card];
    window.localStorage.setItem(SPLASH_KEY, JSON.stringify({ light: pick(theme.light), dark: pick(theme.dark) }));
  } catch { /* storage off: fine */ }
  return theme;
}

/** The theme this browser last showed (before the household's choice loads). */
export function cachedThemeId(): string {
  try { return window.localStorage.getItem(CACHE_KEY) ?? DEFAULT_THEME_ID; } catch { return DEFAULT_THEME_ID; }
}
