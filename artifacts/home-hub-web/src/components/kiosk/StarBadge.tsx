// A chore's or routine's worth before it's done: "★ 10", fixed width so rows line up and the title wraps
// rather than the badge (AJ, 2026-12-15). Nothing for 0 stars.

import { Star } from "lucide-react";

/**
 * "sm" and "md" are fixed widths, so a list's badges line up. "fit" is only as wide as its number, for one badge
 * alone in a tight row (a kid's sets on the gym screen); its width is starBadgeFitPx.
 */
export function StarBadge({ stars, size = "md" }: { stars: number; size?: "sm" | "md" | "fit" }) {
  if (!(stars > 0)) return null;
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center gap-1 rounded-full bg-amber-100 font-semibold tabular-nums text-amber-900 dark:bg-amber-500/20 dark:text-amber-100 ${size === "fit" ? "h-7 whitespace-nowrap px-1.5 text-sm" : size === "sm" ? "h-7 w-[3.75rem] text-sm" : "h-8 w-[4.5rem] text-base"}`}
      aria-label={`${stars} ${stars === 1 ? "star" : "stars"}`}
    >
      <Star className={`${size === "md" ? "h-4 w-4" : "h-3.5 w-3.5"} shrink-0 fill-amber-400 text-amber-500`} aria-hidden="true" />
      {stars > 9999 ? "9999+" : stars}
    </span>
  );
}

/** At most how wide a "fit" badge is, px: its padding, star and gap, then each figure (14 px type, equal-width figures). */
export function starBadgeFitPx(stars: number): number {
  return 31 + 9 * String(stars > 9999 ? "9999+" : Math.round(stars)).length;
}
