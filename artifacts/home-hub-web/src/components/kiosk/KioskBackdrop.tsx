// The photo, preset or theme gradient behind every tab.

import { presetFor, themeBackdropStyle, presetStyle } from "@/lib/kioskBackgrounds";
import { themeById } from "@/lib/themes";
import type { KioskSummary } from "./kioskTypes";

/** Whether the screen shows the household's own photo (then the cards are more see-through, lib/kioskGlass.ts). */
export function backdropIsPhoto(summary: Pick<KioskSummary, "background" | "photoVersion">): boolean {
  // No choice saved (or a photo that's gone): the household theme's own background.
  const background = summary.background ?? (summary.photoVersion ? "photo" : "theme");
  return background === "photo" && !!summary.photoVersion;
}

/** The house photo or a preset, covering the whole screen behind everything. */
export function Backdrop({ summary, isDay, calm, now }: { summary: KioskSummary; isDay: boolean; calm: boolean; now: Date }) {
  const background = summary.background ?? (summary.photoVersion ? "photo" : "theme");
  const usePhoto = backdropIsPhoto(summary);
  const themed = !usePhoto && (background === "theme" || background === "photo");
  return (
    <div className="pointer-events-none fixed inset-0 -z-10 overflow-hidden" aria-hidden="true">
      {usePhoto ? (
        <img
          src={`/api/kiosk/photo?v=${encodeURIComponent(summary.photoVersion ?? "")}`}
          alt=""
          className="h-full w-full scale-105 object-cover motion-safe:animate-[kiosk-drift_60s_ease-in-out_infinite_alternate]"
        />
      ) : (
        <div className="h-full w-full" style={themed ? themeBackdropStyle(themeById(summary.theme), isDay) : presetStyle(presetFor(summary.background, now), isDay)} />
      )}
      {/* Shade the top for the clock and, on the busier tabs, everything a little more. */}
      {/* The theme background keeps its clock side deep already, so it needs only a little, or the pastels go murky. */}
      <div className={`absolute inset-0 bg-gradient-to-b transition-colors duration-700 ${isDay ? (themed ? "from-black/25 via-transparent to-black/5" : "from-black/50 via-black/10 to-black/35") : "from-black/65 via-black/30 to-black/60"}`} />
      <div className={`absolute inset-0 bg-black transition-opacity duration-700 ${calm ? "opacity-25" : "opacity-0"}`} />
    </div>
  );
}
