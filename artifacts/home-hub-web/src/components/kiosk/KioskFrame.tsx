import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import { kioskCameraOpen } from "@/components/kiosk/KioskCameraView";
import { frameDue, type KioskFrame as KioskFrameSettings } from "@/lib/kioskFrame";

// The wall screen's picture frame (rules: lib/kioskFrame.ts).

/** How often the screen checks whether the frame is due. */
const CHECK_MS = 1_000;
/** After the waking tap the fading frame keeps catching taps this long, so that tap never presses what's underneath. */
const WAKE_GUARD_MS = 600;

/**
 * Whether the frame is showing. `blocked` is anything that must stay on
 * screen (a due reminder, a timer or ringing timer, Talk, cooking, the PIN
 * pad, the big timer); it wakes the frame at once and counts as activity,
 * so the wait starts again after it. Any open full-screen overlay
 * (aria-modal: the bus countdown, the routine runner, radar, a camera view…)
 * counts too, so a new one is covered without touching this.
 */
export function useFrameSleep({ frame, blocked, lastTouch, night }: {
  frame: KioskFrameSettings | null;
  blocked: boolean;
  /** The last real touch; 0 until the first one. */
  lastTouch: MutableRefObject<number>;
  night: boolean;
}) {
  const [asleep, setAsleep] = useState(false);
  const lastBusy = useRef(0);
  const loadedAt = useRef(Date.now());

  useEffect(() => {
    if (!frame) { setAsleep(false); return; }
    const check = () => {
      // Any full-screen overlay (aria-modal: the routine runner, radar, bus countdown, a ringing timer…) counts as busy too.
      if (blocked || kioskCameraOpen() || document.querySelector('[aria-modal="true"]') || document.visibilityState !== "visible") {
        lastBusy.current = Date.now();
        setAsleep(false);
        return;
      }
      setAsleep(frameDue(frame, { now: Date.now(), lastTouch: lastTouch.current, lastBusy: lastBusy.current, loadedAt: loadedAt.current, night }));
    };
    check();
    const timer = window.setInterval(check, CHECK_MS);
    return () => window.clearInterval(timer);
  }, [frame, blocked, lastTouch, night]);

  const wake = useCallback(() => {
    lastTouch.current = Date.now();
    setAsleep(false);
  }, [lastTouch]);

  return { asleep, wake };
}

/** The mat around the photo: wide on every side (a little wider at the bottom, like a real one), never less than a finger's width. */
const MAT = "clamp(1.75rem, 8vmin, 7rem)";
const MAT_BOTTOM = "clamp(2rem, 9.5vmin, 8rem)";

export function framePhotoUrl(frame: KioskFrameSettings): string {
  return `/api/kiosk/frame-photo?v=${encodeURIComponent(frame.photoVersion)}`;
}

/**
 * The frame itself. Always mounted while it's set up (invisible and letting
 * taps through until it shows), so the photo is fetched and decoded before
 * the fade starts. It shows only once the photo has loaded: a missing or
 * broken photo leaves the dashboard up (and `onBroken` lets the night clock
 * have its hours back) rather than an empty mat.
 */
export function KioskFrame({ frame, asleep, dim, onWake, onBroken }: {
  frame: KioskFrameSettings;
  asleep: boolean;
  /** The screen's dark look: the photo is dimmed so it doesn't light up the room. */
  dim: boolean;
  onWake: () => void;
  onBroken: (photoVersion: string) => void;
}) {
  // The photo in the mat, with its shape. A new photo is fetched and decoded
  // off-screen first, so the old one stays in the mat while the frame fades
  // out for the change: never an empty mat, even for a moment.
  const [loaded, setLoaded] = useState<{ src: string; ratio: number } | null>(null);
  const [guard, setGuard] = useState(false);
  const src = framePhotoUrl(frame);
  const ratio = loaded?.ratio ?? null;
  const brokenRef = useRef(onBroken);
  brokenRef.current = onBroken;
  const { photoVersion } = frame;
  useEffect(() => {
    let cancelled = false;
    const image = new Image();
    image.decoding = "async";
    const fail = () => { if (!cancelled) brokenRef.current(photoVersion); };
    image.onload = () => {
      const { naturalWidth: width, naturalHeight: height } = image;
      if (!(width > 0 && height > 0)) { fail(); return; }
      void image.decode().catch(() => undefined).then(() => {
        if (!cancelled) setLoaded({ src, ratio: width / height });
      });
    };
    image.onerror = fail;
    image.src = src;
    return () => { cancelled = true; image.onload = null; image.onerror = null; };
  }, [src, photoVersion]);
  useEffect(() => {
    if (!guard) return;
    const timer = window.setTimeout(() => setGuard(false), WAKE_GUARD_MS);
    return () => window.clearTimeout(timer);
  }, [guard]);

  const showing = asleep && loaded?.src === src;
  const wake = () => { setGuard(true); onWake(); };
  return (
    <div
      role={showing ? "button" : undefined}
      aria-label={showing ? "Picture frame. Tap to wake the screen" : undefined}
      aria-hidden={!showing}
      tabIndex={showing ? 0 : -1}
      onPointerDown={showing ? wake : undefined}
      onKeyDown={showing ? wake : undefined}
      onClick={event => event.stopPropagation()}
      className="fixed inset-0 z-[70] flex cursor-none select-none items-center justify-center"
      style={{
        opacity: showing ? 1 : 0,
        visibility: showing || guard ? "visible" : "hidden",
        pointerEvents: showing || guard ? "auto" : "none",
        // A slow fade to the picture, a quick one back to the dashboard.
        transition: showing ? "opacity 1.6s ease-in-out, visibility 0s, filter 2s ease" : "opacity 0.35s ease-out, visibility 0s linear 0.35s, filter 2s ease",
        padding: `${MAT} ${MAT} ${MAT_BOTTOM}`,
        // A warm white mat, a touch darker towards the edges like paper in a frame.
        background: "radial-gradient(ellipse at center, #fbfaf7 0%, #f6f4ef 70%, #eeebe4 100%)",
        boxShadow: "inset 0 0 3rem rgb(60 50 30 / 0.08)",
        filter: dim ? "brightness(0.55)" : undefined,
      }}
    >
      <div
        className="relative"
        style={ratio ? {
          // As big as fits inside the mat, keeping the photo's own shape: never cropped.
          aspectRatio: String(ratio),
          width: `min(calc(100vw - 2 * ${MAT}), calc((100dvh - ${MAT} - ${MAT_BOTTOM}) * ${ratio}))`,
          // The mat's bevelled cut: a thin light edge, then a hairline.
          boxShadow: "0 0 0 max(3px, 0.45vmin) #fffefa, 0 0 0 calc(max(3px, 0.45vmin) + 1px) rgb(60 50 30 / 0.18), 0 1px 3px 1px rgb(0 0 0 / 0.12)",
        } : { width: 1, height: 1 }}
      >
        {loaded && <img src={loaded.src} alt="" draggable={false} className="block h-full w-full object-contain" />}
        {/* The picture sits just behind the mat: a soft shadow along its top and left edges. */}
        <span aria-hidden className="pointer-events-none absolute inset-0 shadow-[inset_0_2px_6px_rgb(0_0_0/0.22),inset_2px_0_4px_rgb(0_0_0/0.10)]" />
      </div>
    </div>
  );
}
