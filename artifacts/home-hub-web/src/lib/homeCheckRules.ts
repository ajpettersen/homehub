// Home check: the parts that need no browser or server, so they can be
// tested on their own (`test:home-check`). Photo sizes, and how a visit's
// findings are sorted and worded. Server: api-server lib/homeCheckRules.ts.

/** The largest picture a vision model reads whole: 28 px patches, an edge limit and a patch limit. */
export const MODEL_EDGE = 2576;
export const MODEL_PATCHES = 4784;
/** The small copy: the model's first look, and thumbnails. */
export const SMALL_EDGE = 1092;

export function fitsModel(width: number, height: number, edge = MODEL_EDGE, patches = MODEL_PATCHES): boolean {
  const across = Math.ceil(width / 28);
  const down = Math.ceil(height / 28);
  return across * 28 <= edge && down * 28 <= edge && across * down <= patches;
}

/**
 * The size to shrink a photo to before sending it: the biggest one the model
 * reads without shrinking it again, so the boxes it draws line up with the
 * picture we kept. Never enlarges.
 */
export function modelSize(width: number, height: number): { width: number; height: number } {
  if (!(width >= 1) || !(height >= 1)) return { width: 0, height: 0 };
  width = Math.round(width);
  height = Math.round(height);
  if (fitsModel(width, height)) return { width, height };
  if (height > width) {
    const turned = modelSize(height, width);
    return { width: turned.height, height: turned.width };
  }
  const aspect = width / height;
  const tall = (w: number) => Math.max(Math.round(w / aspect), 1);
  let low = 1;
  let high = width;
  while (low + 1 < high) {
    const mid = Math.floor((low + high) / 2);
    if (fitsModel(mid, tall(mid))) low = mid; else high = mid;
  }
  return { width: low, height: tall(low) };
}

/** The small copy's size: the long edge at most SMALL_EDGE. Never enlarges. */
export function smallSize(width: number, height: number): { width: number; height: number } {
  if (!(width >= 1) || !(height >= 1)) return { width: 0, height: 0 };
  const scale = Math.min(1, SMALL_EDGE / Math.max(width, height));
  return { width: Math.max(Math.round(width * scale), 1), height: Math.max(Math.round(height * scale), 1) };
}

export type Severity = "fix_now" | "this_season" | "watch";
export const SEVERITY_ORDER: Severity[] = ["fix_now", "this_season", "watch"];
export const SEVERITY_LABEL: Record<Severity, string> = { fix_now: "Fix now", this_season: "This season", watch: "Keep an eye on it" };
export const SEVERITY_SHORT: Record<Severity, string> = { fix_now: "fix now", this_season: "this season", watch: "to watch" };

export const WHO_LABEL = { diy: "Do it yourself", pro: "A pro", either: "You or a pro" } as const;
export const CONFIDENCE_LABEL = { high: "Confident", medium: "Fairly sure", low: "Not sure" } as const;

export function costLabel(low: number, high: number): string {
  if (!(high > 0)) return "";
  const dollars = (n: number) => `$${n.toLocaleString("en-US")}`;
  return low === high || !(low > 0) ? `About ${dollars(high)}` : `${dollars(low)}–${dollars(high)}`;
}

/** "2 fix now · 3 this season · 1 to watch", leaving out the zeros; "Nothing to fix" when all are zero. */
export function countsLabel(counts: Record<Severity, number>): string {
  const parts = SEVERITY_ORDER.filter(severity => counts[severity] > 0).map(severity => `${counts[severity]} ${SEVERITY_SHORT[severity]}`);
  return parts.length ? parts.join(" · ") : "Nothing to fix";
}

/** What went wrong at the model, in plain words. */
export function problemText(problem: string | null): string {
  switch (problem) {
    case "busy": return "The reviewer is busy right now.";
    case "limit": return "That's today's limit for home checks. Try again tomorrow.";
    case "no_key": return "Home check isn't switched on yet.";
    case "declined": return "The reviewer wouldn't look at these photos.";
    case "cut_off":
    case "unreadable": return "The answer didn't come back whole.";
    default: return "Something went wrong.";
  }
}

const AREA_TITLES: Record<string, string> = {
  Mechanical: "Mechanical room", Water: "Water inside", Building: "The building", Outside: "Outside", Cabin: "At the cabin",
};
export const areaTitle = (area: string): string => AREA_TITLES[area] ?? area;

// ── stills from a filmed walk-through ─────────────────────────────────────────

/** The shortest walk-through worth working from, and the fewest stills. */
export const WALK_MIN_SECONDS = 20;

/**
 * Where to look in a walk-through video for its stills: the video is cut
 * into equal stretches (at most `max`, none shorter than 3 seconds), and two
 * moments are tried in each, so the sharper one can be kept (a phone video
 * blurs while walking). Empty when the video is too short to work from.
 */
export function stillSlots(duration: number, max: number): number[][] {
  if (!Number.isFinite(duration) || duration < WALK_MIN_SECONDS || !(max >= 1)) return [];
  const count = Math.min(Math.floor(max), Math.floor(duration / 3));
  const each = duration / count;
  return Array.from({ length: count }, (_, index) => [index * each + each * 0.3, index * each + each * 0.7]);
}

/**
 * How sharp a small grey picture is (the mean size of its edges), and how
 * bright. `pixels` is RGBA, row by row. A blurred or black frame scores low.
 */
export function sharpness(pixels: ArrayLike<number>, width: number, height: number): { sharp: number; light: number } {
  if (!(width >= 3) || !(height >= 3) || pixels.length < width * height * 4) return { sharp: 0, light: 0 };
  const grey = new Float32Array(width * height);
  let light = 0;
  for (let i = 0; i < grey.length; i++) {
    grey[i] = 0.299 * pixels[i * 4] + 0.587 * pixels[i * 4 + 1] + 0.114 * pixels[i * 4 + 2];
    light += grey[i];
  }
  let edges = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const at = y * width + x;
      edges += Math.abs(4 * grey[at] - grey[at - 1] - grey[at + 1] - grey[at - width] - grey[at + width]);
    }
  }
  return { sharp: edges / ((width - 2) * (height - 2)), light: light / grey.length };
}

/** "12 spots · 3 only at this home", for a home's own list. */
export function listLabel(spots: number, own: number): string {
  const total = `${spots} spot${spots === 1 ? "" : "s"}`;
  return own > 0 ? `${total} · ${own} only at this home` : total;
}

// ── reminders ─────────────────────────────────────────────────────────────────

export type RemindEvery = 1 | 3 | 6 | 12;

/** The card's choices, in order. */
export const REMIND_CHOICES: ReadonlyArray<{ every: RemindEvery | null; label: string }> = [
  { every: null, label: "Never" },
  { every: 1, label: "Every month" },
  { every: 3, label: "Every 3 months" },
  { every: 6, label: "Every 6 months" },
  { every: 12, label: "Every year" },
];

/** The picker's value for a time frame, and back ("" = never; anything odd = never). */
export const remindValue = (every: RemindEvery | null | undefined): string => (every ? String(every) : "");
export function remindFromValue(value: string): RemindEvery | null {
  const every = Number(value);
  return every === 1 || every === 3 || every === 6 || every === 12 ? every : null;
}

/**
 * The line under the picker: when it's next, or that it's due. `day` turns
 * "2027-03-17" into the words to show.
 */
export function reminderLine(reminder: { every: RemindEvery | null; dueDay: string | null; nextDay: string | null; showing: boolean }, day: (date: string) => string): string {
  if (!reminder.every) return "No reminders for this home.";
  if (reminder.showing && reminder.dueDay) return `Due since ${day(reminder.dueDay)}.`;
  return reminder.nextDay ? `Next reminder ${day(reminder.nextDay)}.` : "";
}

/** Home's row for a home that's due. */
export const dueCheckText = (name: string): string => (name.trim() ? `Time for a home check at ${name.trim()}` : "Time for a home check");
