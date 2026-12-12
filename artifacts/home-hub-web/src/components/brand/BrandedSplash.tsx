import type { CSSProperties } from "react";
import { cachedThemeId, themeById } from "@/lib/themes";
import { themeBackdropStyle } from "@/lib/kioskBackgrounds";

/** HomeHub's mark: the tilted "H" tile from the sidebar, in the theme's colour. */
export function BrandMark({ className = "h-16 w-16 text-3xl rounded-2xl", style }: { className?: string; style?: CSSProperties }) {
  return (
    <span className={`flex shrink-0 rotate-[-3deg] items-center justify-center bg-primary font-serif font-bold text-primary-foreground shadow-lg shadow-primary/25 ${className}`} style={style} aria-hidden="true">
      H
    </span>
  );
}

/**
 * The screen while HomeHub starts (signing in, loading the account): the mark
 * and the wordmark on the theme's colours, with a slow glow. index.html draws
 * the same picture before any script runs, so opening the app goes splash to
 * page with no blank or jump. Still for people who ask for less motion.
 *
 * `wall`: the wall screen's version, on the theme's backdrop in white.
 */
export function BrandedSplash({ label = "Loading HomeHub…", wall = false }: { label?: string; wall?: boolean }) {
  // The wall screen keeps its own day and night (not this browser's light/dark), so its colours come from the theme directly.
  const hour = new Date().getHours();
  const isDay = hour >= 7 && hour < 19;
  const theme = themeById(cachedThemeId());
  const backdrop: CSSProperties | undefined = wall ? themeBackdropStyle(theme, isDay) : undefined;
  const wallMark: CSSProperties | undefined = wall
    ? (isDay ? { background: "#FFFFFF", color: theme.light.primary } : { background: theme.dark.primary, color: theme.dark.primaryForeground })
    : undefined;
  return (
    <div
      className={`hh-splash flex min-h-[100dvh] flex-col items-center justify-center gap-6 px-6 ${wall ? "bg-black text-white" : "theme-wash bg-background text-foreground"}`}
      style={backdrop}
      role="status"
      aria-live="polite"
    >
      <div className="hh-splash-mark flex items-center gap-3">
        <BrandMark className={wall ? "h-20 w-20 rounded-[1.4rem] text-4xl" : "h-16 w-16 rounded-2xl text-3xl"} style={wallMark} />
        <span className={`font-serif font-bold tracking-tight ${wall ? "text-5xl" : "text-4xl"}`}>HomeHub</span>
      </div>
      <span className={`hh-splash-bar relative h-1 w-28 overflow-hidden rounded-full ${wall ? "bg-white/25" : "bg-primary/15"}`} aria-hidden="true">
        <span className={`absolute inset-y-0 left-0 w-1/3 rounded-full ${wall ? "bg-white/80" : "bg-primary"}`} />
      </span>
      <span className="sr-only">{label}</span>
    </div>
  );
}
