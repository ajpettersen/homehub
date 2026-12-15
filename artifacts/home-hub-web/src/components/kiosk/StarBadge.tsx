// A chore's or routine's worth before it's done: "★ 10", fixed width so rows line up and the title truncates
// rather than the badge (AJ, 2026-12-15). Nothing for 0 stars.

import { Star } from "lucide-react";

export function StarBadge({ stars, size = "md" }: { stars: number; size?: "sm" | "md" }) {
  if (!(stars > 0)) return null;
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center gap-1 rounded-full bg-amber-100 font-semibold tabular-nums text-amber-900 dark:bg-amber-500/20 dark:text-amber-100 ${size === "sm" ? "h-7 w-[3.75rem] text-sm" : "h-8 w-[4.5rem] text-base"}`}
      aria-label={`${stars} ${stars === 1 ? "star" : "stars"}`}
    >
      <Star className={`${size === "sm" ? "h-3.5 w-3.5" : "h-4 w-4"} shrink-0 fill-amber-400 text-amber-500`} aria-hidden="true" />
      {stars > 9999 ? "9999+" : stars}
    </span>
  );
}
