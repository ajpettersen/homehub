import { useEffect } from "react";
import type { KioskFrame } from "@/lib/kioskFrame";

/** A warm white, like a paper mat rather than a screen's pure white. */
const MAT = "#f7f5f0";

export function framePhotoUrl(frame: KioskFrame): string {
  return `/api/kiosk/frame-photo?v=${encodeURIComponent(frame.photoVersion)}`;
}

/**
 * Fetches the framed photo ahead of time, so the frame comes up with its
 * picture the moment the schedule starts (the URL is cached for good).
 */
export function usePreloadFramePhoto(frame: KioskFrame | null | undefined): void {
  const url = frame?.enabled && frame.photoVersion ? framePhotoUrl(frame) : null;
  useEffect(() => {
    if (!url) return;
    const image = new Image();
    image.src = url;
  }, [url]);
}

/**
 * Frame mode: the household's photo in a white mat, filling the screen like a
 * framed print on the wall. The photo keeps its own shape (never cropped);
 * the mat takes up the rest. A tap shows the dashboard for a while. At night
 * (the wall screen's dark look) it's dimmed so it doesn't light up the room.
 */
export function FrameMode({ frame, dim, onWake, onBroken }: {
  frame: KioskFrame;
  dim: boolean;
  onWake: () => void;
  onBroken: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onWake}
      aria-label="Wake the screen"
      className="fixed inset-0 flex cursor-none select-none items-center justify-center overflow-hidden"
      style={{
        background: MAT,
        // The mat: wide on every side, a little wider at the bottom like a real one.
        padding: "clamp(28px, 9vmin, 140px) clamp(28px, 9vmin, 140px) clamp(32px, 10.5vmin, 160px)",
        // Depth where the mat meets the frame around the screen.
        boxShadow: "inset 0 0 2.5vmin rgba(60, 50, 30, 0.10)",
        filter: dim ? "brightness(0.55)" : undefined,
        transition: "filter 2s ease",
      }}
    >
      <img
        src={framePhotoUrl(frame)}
        alt=""
        draggable={false}
        onError={onBroken}
        className="block h-auto max-h-full w-auto max-w-full object-contain"
        // The mat's bevelled cut: a thin light edge with a soft shadow inside the window.
        style={{ boxShadow: "0 0 0 max(3px, 0.45vmin) #fffefa, 0 0 0 calc(max(3px, 0.45vmin) + 1px) rgba(60, 50, 30, 0.18), 0 1px 3px 1px rgba(0, 0, 0, 0.18)" }}
      />
    </button>
  );
}
