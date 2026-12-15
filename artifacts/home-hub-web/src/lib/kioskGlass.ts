// See-through cards over the household's own photo (owner, 2026-12-15). Pure, for test/themes.test.mjs.
//
// Over a photo the wall screen's frosted cards (GLASS in components/kiosk/kioskLayout.tsx) let more of it
// through. A photo can be any brightness, so the card's backdrop is first squeezed into a known range (CSS
// backdrop-filter: blur, then contrast pulls every channel toward the middle, then brightness lifts or
// darkens it), and the card's own colour goes over that at `alpha`. With the backdrop's range known,
// test:themes proves the theme's text, muted text and primary still read at 4.5:1 on the darkest and the
// lightest backdrop it can be. Presets and the theme gradient keep the ordinary glass.

export interface PhotoGlass { alpha: number; contrast: number; brightness: number; blurPx: number }

export const PHOTO_GLASS: { light: PhotoGlass; dark: PhotoGlass } = {
  // Dark text needs a light backdrop: the photo shows through pale, like milk glass.
  light: { alpha: 0.72, contrast: 0.3, brightness: 1.8, blurPx: 8 },
  // Light text: the photo shows through at about half its brightness.
  dark: { alpha: 0.66, contrast: 0.8, brightness: 0.6, blurPx: 8 },
};

/** Each colour channel of the filtered backdrop lies in this range (0–1), whatever the photo. */
export function backdropRange(glass: PhotoGlass): [number, number] {
  const clamp = (value: number) => Math.min(1, Math.max(0, value));
  return [clamp((0.5 - glass.contrast / 2) * glass.brightness), clamp((0.5 + glass.contrast / 2) * glass.brightness)];
}

const filter = (glass: PhotoGlass) => `blur(${glass.blurPx}px) contrast(${glass.contrast}) brightness(${glass.brightness})`;

/** The CSS variables GLASS reads, set on the wall screen's root while the background is the photo. */
export function photoGlassVars(): Record<string, string> {
  return {
    "--kiosk-glass": String(PHOTO_GLASS.light.alpha),
    "--kiosk-glass-dark": String(PHOTO_GLASS.dark.alpha),
    "--kiosk-glass-filter": filter(PHOTO_GLASS.light),
    "--kiosk-glass-filter-dark": filter(PHOTO_GLASS.dark),
  };
}
