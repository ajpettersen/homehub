import type React from "react";

/**
 * A quiet line across the very top of the wall screen: "Kiosk mode" on the
 * left, so it's clear this is the wall screen and not the app, and the small
 * Exit icon on the right (if this screen offers one). Slim and dim on
 * purpose: it's for grown-ups who know to look for it.
 */
export function KioskModeBar({ exit, compact }: { exit: React.ReactNode; compact: boolean }) {
  return (
    // box-content: a status bar or notch (safe-area inset) adds to the strip's height instead of squeezing it.
    <div className={`box-content flex shrink-0 items-center justify-between px-5 pt-[max(0.25rem,env(safe-area-inset-top))] ${compact ? "h-6" : "h-8"}`}>
      <span className="flex items-center gap-2 text-xs font-semibold uppercase tracking-[0.16em] text-white/55 [text-shadow:0_1px_2px_rgb(0_0_0/0.35)]">
        <span className="h-1.5 w-1.5 rounded-full bg-white/45" aria-hidden="true" />
        Kiosk mode
      </span>
      {exit}
    </div>
  );
}
