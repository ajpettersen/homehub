// Each family member's colour, used everywhere their things show (calendar,
// chores, reminders, points, the wall screen), so each kid's stuff is visibly
// theirs. A person's `color` is the background; the text on it is worked out
// here (dark or white, whichever reads better), and every colour in the
// palette is checked to give at least 4.5:1 (WCAG AA) with its text
// (test/person-colors.test.mjs). Older custom colours still work: they get
// whichever text reads better too.

export interface PaletteColor { hex: string; name: string }

/**
 * The first twelve are HomeHub's original colours, so existing people keep
 * theirs (two are a shade deeper now, to read at 4.5:1: see LEGACY).
 */
export const PERSON_COLORS: PaletteColor[] = [
  { hex: "#C1440E", name: "Rust" },
  { hex: "#2D6A4F", name: "Forest" },
  { hex: "#E07B39", name: "Tangerine" },
  { hex: "#4A90D9", name: "Sky blue" },
  { hex: "#9B59B6", name: "Amethyst" },
  { hex: "#E74C3C", name: "Tomato" },
  { hex: "#2ECC71", name: "Mint" },
  { hex: "#F39C12", name: "Marigold" },
  { hex: "#1ABC9C", name: "Turquoise" },
  { hex: "#C2185B", name: "Hot pink" },
  { hex: "#546E7A", name: "Slate" },
  { hex: "#795548", name: "Cocoa" },
  { hex: "#B91C1C", name: "Cherry" },
  { hex: "#1D4ED8", name: "Royal blue" },
  { hex: "#6D28D9", name: "Grape" },
  { hex: "#0F766E", name: "Deep teal" },
  { hex: "#1E3A5F", name: "Navy" },
  { hex: "#3F6212", name: "Olive" },
  { hex: "#FACC15", name: "Sunshine" },
  { hex: "#F9A8D4", name: "Bubblegum" },
  { hex: "#93C5FD", name: "Baby blue" },
  { hex: "#BEF264", name: "Lime" },
  { hex: "#C4B5FD", name: "Lavender" },
  { hex: "#FDBA74", name: "Peach" },
  // Pastels from the household themes (lib/themes.ts), dark text on each.
  { hex: "#86EFAC", name: "Spearmint" },
  { hex: "#FDE047", name: "Lemon" },
  { hex: "#67E8F9", name: "Aqua" },
  { hex: "#FCA5A5", name: "Strawberry" },
  { hex: "#F0ABFC", name: "Orchid" },
  { hex: "#FDA4AF", name: "Raspberry" },
  { hex: "#FCD34D", name: "Mango" },
  { hex: "#A5B4FC", name: "Periwinkle" },
  { hex: "#5EEAD4", name: "Seafoam" },
  { hex: "#99F6E4", name: "Pistachio" },
  { hex: "#7DD3FC", name: "Pastel sky" },
  { hex: "#FED7AA", name: "Apricot" },
  { hex: "#BBF7D0", name: "Honeydew" },
  { hex: "#FEF08A", name: "Butter" },
  { hex: "#BAE6FD", name: "Mist" },
];

const DARK_TEXT = "#111827";
const LIGHT_TEXT = "#FFFFFF";
const FALLBACK = "#64748B";

export function isHexColor(value: unknown): value is string {
  return typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value);
}

function channels(hex: string): [number, number, number] {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function luminance(hex: string): number {
  const [r, g, b] = channels(hex).map(value => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio between two #RRGGBB colours (1 to 21). */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Original colours that were a little too light for their text, and the shade shown instead. */
const LEGACY: Record<string, string> = { "#E91E8C": "#C2185B", "#607D8B": "#546E7A" };

/** The person's colour, or a neutral grey when they have none (or it isn't a colour). */
export function personColor(color: string | null | undefined): string {
  if (!isHexColor(color)) return FALLBACK;
  return LEGACY[color.toUpperCase()] ?? color;
}

/** Whether `color` is this palette entry (counting an original colour as its deeper shade). */
export function sameColor(color: string | null | undefined, hex: string): boolean {
  return personColor(color).toUpperCase() === hex.toUpperCase();
}

/** Text to put on the person's colour: dark or white, whichever has more contrast. */
export function textOn(color: string | null | undefined): string {
  const bg = personColor(color);
  return contrast(bg, DARK_TEXT) >= contrast(bg, LIGHT_TEXT) ? DARK_TEXT : LIGHT_TEXT;
}

/** Background and text for a person's chip, avatar or badge. */
export function personStyle(color: string | null | undefined): { backgroundColor: string; color: string } {
  return { backgroundColor: personColor(color), color: textOn(color) };
}

function mix(hex: string, toward: [number, number, number], amount: number): string {
  const [r, g, b] = channels(hex);
  const out = [r, g, b].map((value, index) => Math.round(value + (toward[index] - value) * amount));
  return `#${out.map(value => value.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * The person's colour as text or a thin mark on the page itself (light by
 * day, near-black by night): darkened or lightened just enough to read at
 * 4.5:1, so a pale colour still works as a time or a name.
 */
export function inkFor(color: string | null | undefined, surface: "light" | "dark"): string {
  const base = personColor(color);
  const page = surface === "light" ? "#FFFFFF" : "#111827";
  const toward: [number, number, number] = surface === "light" ? [0, 0, 0] : [255, 255, 255];
  for (let step = 0; step <= 20; step++) {
    const candidate = mix(base, toward, step / 20);
    if (contrast(candidate, page) >= 4.5) return candidate;
  }
  return surface === "light" ? DARK_TEXT : LIGHT_TEXT;
}

/**
 * CSS variables for one or more people, for components that colour by class
 * (the wall screen's calendar): --pc (fill), --pc-fg (text on it), --pc-ink
 * and --pc-ink-dark (text on the page), and --pc-stripes (every person's
 * colour, for marks that show several people).
 */
export function personVars(colors: Array<string | null | undefined>): Record<string, string> {
  const list = colors.length > 0 ? colors.map(personColor) : [FALLBACK];
  const first = list[0];
  const stripes = list.length === 1
    ? first
    : `linear-gradient(180deg, ${list.map((hex, index) => `${hex} ${(index / list.length) * 100}% ${((index + 1) / list.length) * 100}%`).join(", ")})`;
  return {
    "--pc": first,
    "--pc-fg": textOn(first),
    "--pc-ink": inkFor(first, "light"),
    "--pc-ink-dark": inkFor(first, "dark"),
    "--pc-stripes": stripes,
  };
}
