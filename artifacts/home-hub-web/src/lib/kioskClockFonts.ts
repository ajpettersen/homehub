// The wall screen's clock fonts (Settings → Wall screen → Clock font). The
// clocks and countdowns wear `.kiosk-clock` (index.css), which reads
// --kiosk-clock-font; applyClockFont sets it from the summary's `clockFont`.
// The faces are bundled (src/assets/kiosk-fonts, OFL), never fetched from a
// CDN, and a face downloads only once something uses it. Ids match the
// server's CLOCK_FONTS (api-server lib/kioskClockFont.ts).

import archivoBlack from "@/assets/kiosk-fonts/archivo-black.woff2?url";
import bebasNeue from "@/assets/kiosk-fonts/bebas-neue.woff2?url";
import atkinsonBold from "@/assets/kiosk-fonts/atkinson-hyperlegible-bold.woff2?url";
import nunitoBold from "@/assets/kiosk-fonts/nunito-bold.woff2?url";

export type ClockFontId = "block" | "tall" | "clear" | "rounded";

export interface ClockFont {
  id: ClockFontId;
  /** What Settings calls it. */
  label: string;
  /** One plain line for Settings. */
  note: string;
  family: string;
  url: string;
  /**
   * How wide its digits run against the old serif clock's (1 = the same).
   * Clocks sized to fit their box divide by this, so a wide face shrinks to
   * fit and a narrow one can grow. Measured against the old serif's
   * estimates, worst case over "00:00" and "Done" (the timers' word).
   */
  width: number;
}

export const CLOCK_FONTS: readonly ClockFont[] = [
  { id: "block", label: "Block", note: "Heavy and wide, easiest to read across the room", family: "HomeHub Clock Block", url: archivoBlack, width: 1.27 },
  { id: "tall", label: "Tall block", note: "Narrow and tall, so the numbers can be bigger", family: "HomeHub Clock Tall", url: bebasNeue, width: 0.74 },
  { id: "clear", label: "Clear", note: "Made for low vision: a slashed zero, open 3s", family: "HomeHub Clock Clear", url: atkinsonBold, width: 1.1 },
  { id: "rounded", label: "Rounded", note: "Soft and friendly", family: "HomeHub Clock Rounded", url: nunitoBold, width: 1.12 },
];

/** No setting (or an older server): Block, the most legible block face. */
export const DEFAULT_CLOCK_FONT: ClockFontId = "block";

export function clockFont(id: unknown): ClockFont {
  return CLOCK_FONTS.find(font => font.id === id) ?? CLOCK_FONTS.find(font => font.id === DEFAULT_CLOCK_FONT)!;
}

/** The CSS font stack for a face, falling back to the app's sans. */
export function clockFontStack(id: unknown): string {
  return `"${clockFont(id).family}", var(--font-sans), sans-serif`;
}

let declared = false;
/** Declares every face once (a face's file loads only when text uses it). */
export function declareClockFonts(): void {
  if (declared || typeof document === "undefined") return;
  declared = true;
  const style = document.createElement("style");
  style.dataset.kioskClockFonts = "";
  style.textContent = CLOCK_FONTS.map(font =>
    `@font-face{font-family:"${font.family}";src:url("${font.url}") format("woff2");font-weight:100 900;font-style:normal;font-display:swap;}`,
  ).join("\n");
  document.head.append(style);
}

/** Puts the chosen face on the page (also reaching overlays outside the wall screen's root). */
export function applyClockFont(id: unknown): void {
  if (typeof document === "undefined") return;
  declareClockFonts();
  const root = document.documentElement.style;
  root.setProperty("--kiosk-clock-font", clockFontStack(id));
  root.setProperty("--kiosk-clock-width", String(clockFont(id).width));
}
