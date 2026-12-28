// The wall screen's font (Settings → Wall screen → Font). Each choice is a
// family of two bundled faces in one style: a text face the whole wall screen
// wears, and a clock face for its clocks, countdowns and big numbers.
// index.css puts the text face (--kiosk-font) on every kiosk root and over the
// app's own font classes inside them; `.kiosk-clock` reads --kiosk-clock-font.
// applyClockFont sets both from the screen's `clockFont` (the summary's, and
// /api/kiosk/screen's, which the gym screen shares through KioskEntry).
// The faces are bundled (src/assets/kiosk-fonts, OFL), never fetched from a
// CDN. The wall screen declares only the chosen family, so only its two files
// download; Settings declares all four for its samples. Ids match the
// server's CLOCK_FONTS (api-server lib/kioskClockFont.ts).

import archivoBlack from "@/assets/kiosk-fonts/archivo-black.woff2?url";
import archivo from "@/assets/kiosk-fonts/archivo.woff2?url";
import bebasNeue from "@/assets/kiosk-fonts/bebas-neue.woff2?url";
import oswald from "@/assets/kiosk-fonts/oswald.woff2?url";
import atkinsonBold from "@/assets/kiosk-fonts/atkinson-hyperlegible-bold.woff2?url";
import atkinsonNext from "@/assets/kiosk-fonts/atkinson-hyperlegible-next.woff2?url";
import nunitoBold from "@/assets/kiosk-fonts/nunito-bold.woff2?url";
import nunito from "@/assets/kiosk-fonts/nunito.woff2?url";

export type ClockFontId = "block" | "tall" | "clear" | "rounded";

/**
 * A text face: one variable file for every weight in `weights`, the range it
 * really has. Each covers every weight the wall screen uses (200 for the
 * thermostat's big number, 400 to 600 for everything else; kioskSizes.ts), so
 * nothing is ever faked bold.
 */
export interface TextFace {
  family: string;
  url: string;
  weights: readonly [number, number];
}

export interface ClockFont {
  id: ClockFontId;
  /** What Settings calls it. */
  label: string;
  /** One plain line for Settings. */
  note: string;
  /** The clock face (`.kiosk-clock`): one weight, with equal-width figures. */
  family: string;
  url: string;
  /**
   * How wide its digits run against the old serif clock's (1 = the same).
   * Clocks sized to fit their box divide by this, so a wide face shrinks to
   * fit and a narrow one can grow. Measured against the old serif's
   * estimates, worst case over "00:00" and "Done" (the timers' word).
   */
  width: number;
  /** Everything else on the wall screen: the clock face's own family, or its closest match with lowercase. */
  text: TextFace;
}

export const CLOCK_FONTS: readonly ClockFont[] = [
  { id: "block", label: "Block", note: "Sturdy and wide, easiest to read across the room", family: "HomeHub Clock Block", url: archivoBlack, width: 1.27,
    text: { family: "HomeHub Text Block", url: archivo, weights: [100, 900] } },
  { id: "tall", label: "Tall block", note: "Narrow and tall, so the numbers can be bigger", family: "HomeHub Clock Tall", url: bebasNeue, width: 0.74,
    text: { family: "HomeHub Text Tall", url: oswald, weights: [200, 700] } },
  { id: "clear", label: "Clear", note: "Made for low vision: a slashed zero, open 3s", family: "HomeHub Clock Clear", url: atkinsonBold, width: 1.1,
    text: { family: "HomeHub Text Clear", url: atkinsonNext, weights: [200, 800] } },
  { id: "rounded", label: "Rounded", note: "Soft and friendly", family: "HomeHub Clock Rounded", url: nunitoBold, width: 1.12,
    text: { family: "HomeHub Text Rounded", url: nunito, weights: [200, 1000] } },
];

/** No setting (or an older server): Block, the most legible block face. */
export const DEFAULT_CLOCK_FONT: ClockFontId = "block";

export function isClockFontId(id: unknown): id is ClockFontId {
  return CLOCK_FONTS.some(font => font.id === id);
}

export function clockFont(id: unknown): ClockFont {
  return CLOCK_FONTS.find(font => font.id === id) ?? CLOCK_FONTS.find(font => font.id === DEFAULT_CLOCK_FONT)!;
}

/** The CSS font stack for a clock face: its own text face behind it, for anything the face lacks. */
export function clockFontStack(id: unknown): string {
  const font = clockFont(id);
  return `"${font.family}", "${font.text.family}", sans-serif`;
}

/** The CSS font stack for a family's text face. Plain names only, so a canvas can measure with it too. */
export function textFontStack(id: unknown): string {
  return `"${clockFont(id).text.family}", sans-serif`;
}

function faceRules(font: ClockFont): string {
  const [light, heavy] = font.text.weights;
  return [
    // A single weight that answers for every weight, so a clock is never faked bold.
    `@font-face{font-family:"${font.family}";src:url("${font.url}") format("woff2");font-weight:100 900;font-style:normal;font-display:swap;}`,
    `@font-face{font-family:"${font.text.family}";src:url("${font.text.url}") format("woff2");font-weight:${light} ${heavy};font-style:normal;font-display:swap;}`,
  ].join("\n");
}

const declared = new Set<ClockFontId>();
/** Declares one family (its files load only once text uses them, or applyClockFont asks). */
function declareFamily(font: ClockFont): void {
  if (declared.has(font.id) || typeof document === "undefined") return;
  declared.add(font.id);
  const style = document.createElement("style");
  style.dataset.kioskFont = font.id;
  style.textContent = faceRules(font);
  document.head.append(style);
}

/** Declares every family, for Settings' samples (a face's file loads only when text uses it). */
export function declareClockFonts(): void {
  for (const font of CLOCK_FONTS) declareFamily(font);
}

// ── Which font this screen wears ──────────────────────────────────────────────

/** The last id the screen was told, so a reload wears it before the summary arrives. */
const REMEMBERED_KEY = "homehub:kiosk-font";

function rememberedFont(): ClockFontId | null {
  try {
    const value = window.localStorage.getItem(REMEMBERED_KEY);
    return isClockFontId(value) ? value : null;
  } catch {
    return null;
  }
}

function remember(id: ClockFontId): void {
  try { window.localStorage.setItem(REMEMBERED_KEY, id); } catch { /* fine */ }
}

let applied: ClockFontId | null = null;

/**
 * Puts a family on the page: both faces' variables on <html> (so overlays
 * outside the wall screen's root have them too), and starts its two files
 * loading. With no id (no summary yet, or an older server) it keeps what this
 * screen wore last time, else the default.
 */
export function applyClockFont(id?: unknown): void {
  if (typeof document === "undefined") return;
  const known = isClockFontId(id) ? id : null;
  const font = clockFont(known ?? applied ?? rememberedFont() ?? DEFAULT_CLOCK_FONT);
  if (known) remember(known);
  declareFamily(font);
  const root = document.documentElement.style;
  root.setProperty("--kiosk-clock-font", clockFontStack(font.id));
  root.setProperty("--kiosk-clock-width", String(font.width));
  root.setProperty("--kiosk-font", textFontStack(font.id));
  if (applied === font.id) return;
  applied = font.id;
  try {
    void document.fonts?.load(`400 16px "${font.text.family}"`).catch(() => undefined);
    void document.fonts?.load(`400 16px "${font.family}"`).catch(() => undefined);
  } catch { /* an old browser: the text asks for them itself */ }
  fontsChanged();
}

const loadedFaces = new Set<ClockFontId>();
/**
 * The variables for one box on a page (a saved show's replay) instead of the
 * whole of it, and its two files. Loaded without a <style>, which a shared
 * show's page doesn't allow.
 */
export function fontForBox(id: unknown): Record<string, string> {
  const font = clockFont(id);
  if (typeof FontFace !== "undefined" && !loadedFaces.has(font.id)) {
    loadedFaces.add(font.id);
    const [light, heavy] = font.text.weights;
    for (const face of [
      new FontFace(font.family, `url("${font.url}") format("woff2")`, { weight: "100 900" }),
      new FontFace(font.text.family, `url("${font.text.url}") format("woff2")`, { weight: `${light} ${heavy}` }),
    ]) {
      document.fonts.add(face);
      void face.load().then(fontsChanged, () => undefined);
    }
  }
  return { "--kiosk-clock-font": clockFontStack(font.id), "--kiosk-clock-width": String(font.width), "--kiosk-font": textFontStack(font.id) };
}

/** The text face's stack once a family is on the page (what canvases measure with), else null. */
export function appliedTextFontStack(): string | null {
  return applied ? textFontStack(applied) : null;
}

// ── Measuring again when the letters change ───────────────────────────────────
// Rows sized before they're drawn (Home's Coming up, the calendar, the Cameras
// tile) measure with a canvas, which only knows the font as it stands. This
// version is 0 until the page's fonts have first loaded, then changes whenever
// the family changes or a font file finishes loading, so they measure again.

let version = typeof document === "undefined" || !document.fonts || document.fonts.status === "loaded" ? 1 : 0;
const listeners = new Set<() => void>();
let watching = false;

function fontsChanged(): void {
  version += 1;
  for (const listener of listeners) listener();
}

function watchFonts(): void {
  if (watching || typeof document === "undefined" || !document.fonts) return;
  watching = true;
  document.fonts.addEventListener?.("loadingdone", fontsChanged);
  document.fonts.addEventListener?.("loadingerror", fontsChanged);
  void document.fonts.ready.then(() => { if (version === 0) fontsChanged(); });
}

export function subscribeKioskFonts(listener: () => void): () => void {
  watchFonts();
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function kioskFontsVersion(): number {
  return version;
}
