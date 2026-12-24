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

/**
 * The house photo or a preset, covering the whole screen behind everything. `photoPath`: where this screen
 * reads the photo (the gym screen has its own route; the signed-in preview the app's). `still`: no slow
 * drift (the gym screen, so nothing under its frosted cards moves while it waits).
 */
export function Backdrop({ summary, isDay, calm, now, photoPath = "/api/kiosk/photo", still = false }: {
  summary: Pick<KioskSummary, "background" | "photoVersion" | "theme">; isDay: boolean; calm: boolean; now: Date; photoPath?: string; still?: boolean;
}) {
  const background = summary.background ?? (summary.photoVersion ? "photo" : "theme");
  const usePhoto = backdropIsPhoto(summary);
  const themed = !usePhoto && (background === "theme" || background === "photo");
  return (
    <div className="pointer-events-none fixed inset-0 -z-10 overflow-hidden" aria-hidden="true">
      {usePhoto ? (
        <img
          src={`${photoPath}?v=${encodeURIComponent(summary.photoVersion ?? "")}`}
          alt=""
          className={`h-full w-full scale-105 object-cover ${still ? "" : "motion-safe:animate-[kiosk-drift_60s_ease-in-out_infinite_alternate]"}`}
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
