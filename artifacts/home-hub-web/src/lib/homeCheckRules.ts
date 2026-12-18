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
