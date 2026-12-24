import { useEffect, useRef, useState } from "react";

/** How long the label stays after the screen opens or is tapped. */
const SHOW_MS = 5_000;

/**
 * A small "Kiosk mode" label at the top centre of the wall screen. It shows
 * for a few seconds when the screen opens and whenever someone taps, then
 * fades away, so the screen is full-bleed the rest of the time. Taps go
 * straight through it. When this screen offers Exit, it says how: hold the
 * clock (useLongPress in Kiosk.tsx), which keeps Exit away from small fingers
 * and from the buttons under the label.
 */
export function KioskModeBar({ exitHint, inHero = false, oneLine = false, inGap = false }: {
  exitHint: boolean;
  /**
   * Landscape Home: the top centre is where the right column's first card
   * starts (its icon and title), so Home draws the label inside the clock's
   * box instead, in its right corner, in two short lines. "top" when the
   * weather sits under the clock (its row, and the Radar button, run along
   * the bottom); "bottom" when the weather is beside the clock (the Radar
   * button is beside the temperature, at the top of the weather).
   */
  inHero?: false | "top" | "bottom" | "inline";
  /** "inline" in a short bar with pills: one line ("Kiosk mode · hold the clock to exit"), so it fits under them. */
  oneLine?: boolean;
  /**
   * The gym screen, which has no clock bar: a slim label centred on the 8 px gap above its tab bar (its parent), over
   * nothing but the cards' bottom edge and the bar's padding.
   */
  inGap?: boolean;
}) {
  const [shown, setShown] = useState(true);
  const hideTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    const show = () => {
      setShown(true);
      window.clearTimeout(hideTimer.current);
      hideTimer.current = window.setTimeout(() => setShown(false), SHOW_MS);
    };
    show();
    window.addEventListener("pointerdown", show, { capture: true });
    return () => {
      window.removeEventListener("pointerdown", show, { capture: true });
      window.clearTimeout(hideTimer.current);
    };
  }, []);

  const fade = `pointer-events-none transition-opacity duration-500 ${shown ? "opacity-100" : "opacity-0"}`;
  if (inGap) {
    return (
      <div className={`absolute inset-x-0 -top-3 z-40 flex justify-center ${fade}`} aria-hidden={!shown}>
        <span data-wall-corner-avoid="" className="flex h-4 items-center gap-1.5 rounded-full bg-black/60 px-2.5 text-[11px] font-medium uppercase leading-none tracking-[0.14em] text-white/90">
          <span className="h-1 w-1 rounded-full bg-white/70" aria-hidden="true" />
          Kiosk mode
        </span>
      </div>
    );
  }
  if (inHero) {
    // "inline": Home places it itself, in a column with its pills.
    const place = inHero === "inline" ? "" : `absolute right-2 z-10 ${inHero === "top" ? "top-2" : "bottom-2"}`;
    return (
      // data-wall-corner-avoid: the wall app's Update button keeps clear of it (lib/wallAppCorner.ts).
      <div className={`${place} ${fade}`} aria-hidden={!shown} data-wall-corner-avoid="">
        {oneLine ? (
          <span className="flex items-center gap-2 whitespace-nowrap rounded-full bg-black/45 px-3 py-1 text-xs font-medium uppercase tracking-[0.14em] text-white/85 backdrop-blur-md">
            <span className="h-1.5 w-1.5 rounded-full bg-white/70" aria-hidden="true" />
            Kiosk mode
            {exitHint && <span className="normal-case tracking-normal text-white/75">· hold the clock to exit</span>}
          </span>
        ) : (
          <span className="flex flex-col items-end gap-0.5 rounded-2xl bg-black/45 px-3 py-1.5 text-right text-xs font-medium text-white/85 backdrop-blur-md">
            <span className="flex items-center gap-2 uppercase tracking-[0.14em]"><span className="h-1.5 w-1.5 rounded-full bg-white/70" aria-hidden="true" />Kiosk mode</span>
            {exitHint && <span className="text-white/75">Hold the clock to exit</span>}
          </span>
        )}
      </div>
    );
  }
  return (
    <div
      className={`absolute inset-x-0 top-0 z-40 flex justify-center pt-[max(0.375rem,env(safe-area-inset-top))] ${fade}`}
      aria-hidden={!shown}
    >
      <span data-wall-corner-avoid="" className="flex items-center gap-2 rounded-full bg-black/45 px-3 py-1 text-xs font-medium uppercase tracking-[0.14em] text-white/85 backdrop-blur-md">
        <span className="h-1.5 w-1.5 rounded-full bg-white/70" aria-hidden="true" />
        Kiosk mode
        {exitHint && <span className="normal-case tracking-normal text-white/75">· hold the clock to exit</span>}
      </span>
    </div>
  );
}
