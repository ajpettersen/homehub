// The photo, preset or theme gradient behind every tab.

import { useEffect, useState } from "react";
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
        <BackdropPhoto src={`${photoPath}?v=${encodeURIComponent(summary.photoVersion ?? "")}`} still={still} />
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

/** The photo is drawn a little bigger than the screen (scale-105). */
const OVERSIZE = 1.05;

/**
 * The background photo. Settings saves it up to 2400 px long, which is 15 MB in memory once decoded: fine on the
 * kitchen's tablet, a lot on the gym's (`still`), which has 2 GB for everything. There it's shrunk once to the size
 * it's shown at. If that can't be done, the photo as saved.
 */
function BackdropPhoto({ src, still }: { src: string; still: boolean }) {
  const wide = window.innerWidth >= window.innerHeight; // a turned screen needs another size
  const [shrunk, setShrunk] = useState<string | null>(null);
  useEffect(() => {
    if (!still) return;
    let gone = false, made: string | null = null;
    void shrinkPhoto(src).then(url => { made = url; if (gone) URL.revokeObjectURL(url); else setShrunk(url); }, () => { if (!gone) setShrunk(src); });
    return () => { gone = true; if (made) URL.revokeObjectURL(made); };
  }, [src, still, wide]);
  const shown = still ? shrunk : src;
  if (!shown) return null;
  return (
    <img
      src={shown}
      alt=""
      className={`h-full w-full scale-105 object-cover ${still ? "" : "motion-safe:animate-[kiosk-drift_60s_ease-in-out_infinite_alternate]"}`}
    />
  );
}

async function shrinkPhoto(src: string): Promise<string> {
  const response = await fetch(src);
  if (!response.ok) throw new Error(String(response.status));
  const file = await response.blob();
  const bitmap = await createImageBitmap(file);
  const canvas = document.createElement("canvas");
  try {
    const sharp = OVERSIZE * window.devicePixelRatio;
    const scale = Math.min(1, Math.max(window.innerWidth * sharp / bitmap.width, window.innerHeight * sharp / bitmap.height));
    if (scale > 0.9) return URL.createObjectURL(file); // about the right size already
    canvas.width = Math.ceil(bitmap.width * scale);
    canvas.height = Math.ceil(bitmap.height * scale);
    const drawing = canvas.getContext("2d");
    if (!drawing) throw new Error("no canvas");
    drawing.imageSmoothingQuality = "high";
    drawing.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const small = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/jpeg", 0.88));
    if (!small) throw new Error("not saved");
    return URL.createObjectURL(small);
  } finally {
    bitmap.close();
    canvas.width = canvas.height = 0; // its memory goes now, not at the next clean-up
  }
}
