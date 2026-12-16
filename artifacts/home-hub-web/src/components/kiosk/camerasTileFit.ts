// What Home's Cameras tile (KioskHomeTiles.tsx → CamerasTile) can show without cutting a camera's name.
// Pure, so test/kiosk-cameras-tile.test.mjs can check it with a made-up text measure.
//
// Several cameras: "Who's out there?", then only whole names that fit on the tile's name lines
// ("Front Door · Driveway · +2 more"); when not even one name and "+N more" fit, a count
// ("4 cameras · tap to pick"). One camera: its name, wrapped onto two lines if the tile is tall
// enough, then smaller (kioskSizes' value → base, then base with closer lines), and "…" only when nothing else fits.
// The Look pill goes when keeping it would cost a name (the whole tile is the button anyway).

/** Text sizes the tile uses (KIOSK_TEXT.value is text-lg; the muted lines are text-base). */
// `tight` is the base size with closer lines, for two lines in a short slim tile; the size itself never goes below base.
export const CAMERA_TILE_FONTS = { lg: { px: 18, line: 28 }, base: { px: 16, line: 24 }, tight: { px: 16, line: 20 } } as const;
export type CameraTileFont = keyof typeof CAMERA_TILE_FONTS;

/** Width of a piece of text, in px, at a font size (regular weight unless `weight` says otherwise). */
export type MeasureText = (text: string, px: number, weight?: number) => number;

export const CAMERA_NAME_SEPARATOR = " · ";
/** Most name lines a tile gets (a calm glance, not a list). */
export const CAMERA_TILE_MAX_LINES = 2;
/** The Look pill: an icon (20), a 6 px gap and 16 px padding each side, plus the word; and the 12 px gap before it. */
export const lookPillWidth = (measure: MeasureText) => Math.ceil(measure("Look", 16, 500)) + 20 + 6 + 32 + 12;

export type CamerasTilePlan =
  | {
    kind: "one"; pill: boolean; font: CameraTileFont;
    /** The name, already broken into lines; `clamped` when the last one still has to end in "…". */
    lines: string[]; clamped: boolean; subtitle: boolean;
  }
  | {
    kind: "many"; pill: boolean;
    /** Whole names per line; when `hidden` > 0 the last item of the last line is "+N more" (it may be alone on its line). */
    lines: string[][]; hidden: number;
    /** Not even one name fits: this line instead ("4 cameras · tap to pick"). */
    count: string | null;
  };

/** Greedy line packing of item widths; null if an item is wider than a line. */
function pack(widths: readonly number[], width: number, separator: number): number[][] | null {
  const lines: number[][] = [];
  let used = 0;
  for (let index = 0; index < widths.length; index++) {
    const item = widths[index];
    if (item > width) return null;
    const line = lines[lines.length - 1];
    if (line && used + separator + item <= width) {
      line.push(index);
      used += separator + item;
    } else {
      lines.push([index]);
      used = item;
    }
  }
  return lines;
}

/** Whole names, in order, then "+N more" (the last item, see `moreText`): as many names as fit in `lines` lines of `width`. */
export function packCameraNames(names: readonly string[], width: number, lines: number, measure: MeasureText): { lines: string[][]; hidden: number } | null {
  const px = CAMERA_TILE_FONTS.base.px;
  const widths = names.map(name => Math.ceil(measure(name, px)));
  const separator = Math.ceil(measure(CAMERA_NAME_SEPARATOR, px));
  for (let shown = names.length; shown >= 1; shown--) {
    const hidden = names.length - shown;
    const items = hidden ? [...widths.slice(0, shown), Math.ceil(measure(moreText(hidden), px))] : widths.slice(0, shown);
    const packed = pack(items, width, separator);
    if (packed && packed.length <= lines) {
      return { lines: packed.map(line => line.map(index => index < shown ? names[index] : moreText(hidden))), hidden };
    }
  }
  return null;
}

export const moreText = (hidden: number) => `+${hidden} more`;

/** A name broken at spaces into lines of `width`; null if one word alone is wider than a line. */
export function wrapName(name: string, width: number, px: number, measure: MeasureText): string[] | null {
  const words = name.trim().split(/\s+/);
  const lines: string[] = [];
  for (const word of words) {
    if (measure(word, px) > width) return null;
    const last = lines[lines.length - 1];
    if (last !== undefined && measure(`${last} ${word}`, px) <= width) lines[lines.length - 1] = `${last} ${word}`;
    else lines.push(word);
  }
  return lines;
}

export function planCamerasTile({ names, size, width, height, narrow, measure }: {
  names: readonly string[];
  size: "row" | "slim";
  /** The content row's width (text plus the Look pill, when there is one). */
  width: number;
  /** Height for the tile's words: the row tile's content area, or a slim tile's height under its label (less a little air). */
  height: number;
  /** A narrow row tile never has the Look pill. */
  narrow: boolean;
  measure: MeasureText;
}): CamerasTilePlan {
  const pillRoom = lookPillWidth(measure);
  const pills = size === "row" && !narrow ? [true, false] : [false];
  const textWidth = (pill: boolean) => Math.max(0, width - (pill ? pillRoom : 0));
  const subtitleLine = CAMERA_TILE_FONTS.base.line;

  if (names.length === 1) {
    const name = names[0];
    const tries: Array<{ font: CameraTileFont; pill: boolean; subtitle: boolean }> = [];
    for (const font of ["lg", "base", "tight"] as const) {
      if (size === "slim") tries.push({ font, pill: false, subtitle: false });
      else for (const subtitle of [true, false]) for (const pill of pills) tries.push({ font, pill, subtitle });
    }
    for (const attempt of tries) {
      const { px, line } = CAMERA_TILE_FONTS[attempt.font];
      // The bigger size stays on one line in a slim tile; two lines are for the smaller one.
      const maxLines = size === "slim" && attempt.font === "lg" ? 1 : CAMERA_TILE_MAX_LINES;
      const lines = wrapName(name, textWidth(attempt.pill), px, measure);
      if (lines && lines.length <= maxLines && lines.length * line + (attempt.subtitle ? subtitleLine : 0) <= height) {
        return { kind: "one", ...attempt, lines, clamped: false };
      }
    }
    // Last resort: the smaller size on as many lines as fit, the last one ending in "…".
    const { px, line } = CAMERA_TILE_FONTS.base;
    const room = Math.max(1, Math.min(CAMERA_TILE_MAX_LINES, Math.floor(height / line)));
    const words = name.trim().split(/\s+/);
    const lines: string[] = [];
    for (const word of words) {
      const last = lines[lines.length - 1];
      if (last !== undefined && (lines.length === room || measure(`${last} ${word}`, px) <= textWidth(false))) lines[lines.length - 1] = `${last} ${word}`;
      else lines.push(word);
    }
    return { kind: "one", font: "base", pill: false, subtitle: false, lines, clamped: true };
  }

  // Several: the first line is "Who's out there?" (row) and the names share what's under it.
  const nameLines = size === "slim" ? 0 : Math.min(CAMERA_TILE_MAX_LINES, Math.floor((height - CAMERA_TILE_FONTS.lg.line) / subtitleLine));
  let best: { pill: boolean; packed: { lines: string[][]; hidden: number } | null } | null = null;
  for (const pill of pills) {
    const packed = nameLines > 0 ? packCameraNames(names, textWidth(pill), nameLines, measure) : null;
    const shown = packed ? names.length - packed.hidden : 0;
    const bestShown = best?.packed ? names.length - best.packed.hidden : 0;
    // The pill stays unless dropping it shows more names.
    if (!best || shown > bestShown) best = { pill, packed };
  }
  const chosen = best ?? { pill: false, packed: null };
  if (chosen.packed) return { kind: "many", pill: chosen.pill, lines: chosen.packed.lines, hidden: chosen.packed.hidden, count: null };
  const long = `${names.length} cameras · tap to pick`;
  const count = measure(long, CAMERA_TILE_FONTS.base.px) <= textWidth(chosen.pill) ? long : `${names.length} cameras`;
  return { kind: "many", pill: chosen.pill, lines: [], hidden: names.length, count };
}
