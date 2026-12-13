import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import { kioskCameraOpen } from "@/components/kiosk/KioskCameraView";

/**
 * The wall screen's picture frame (Settings → Wall screen → Picture frame):
 * after a while with no touch the screen fades to one photo inside a white
 * mat, like an art-mode TV, and a touch brings the dashboard back. The night
 * clock (10 pm to 6 am) still wins; Kiosk returns it before any of this.
 */
export interface KioskFrameSettings {
  /** Minutes without a touch before the frame shows. */
  idleMinutes: number;
  /** Changes whenever the photo does, so the photo is cached by URL. */
  photoVersion: string;
}

/** How often the screen checks whether it's been left alone long enough. */
const CHECK_MS = 1_000;
/** After the waking tap the fading frame keeps catching taps this long, so that tap never presses what's underneath. */
const WAKE_GUARD_MS = 600;

/**
 * Whether the frame is showing. `blocked` is anything that must stay on
 * screen (a due reminder, a timer, Talk, cooking, the PIN pad); it wakes the
 * frame at once and counts as activity, so the wait starts again after it.
 * A camera view counts too (it lives outside the wall screen's own element).
 */
export function useFrameSleep(idleMinutes: number | null, blocked: boolean, lastTouch: MutableRefObject<number>) {
  const [asleep, setAsleep] = useState(false);
  const lastBusy = useRef(Date.now());
  const idleMs = idleMinutes && idleMinutes > 0 ? idleMinutes * 60_000 : null;

  useEffect(() => {
    if (!idleMs) { setAsleep(false); return; }
    const check = () => {
      if (blocked || kioskCameraOpen() || document.visibilityState !== "visible") {
        lastBusy.current = Date.now();
        setAsleep(false);
        return;
      }
      setAsleep(Date.now() - Math.max(lastTouch.current, lastBusy.current) >= idleMs);
    };
    check();
    const timer = window.setInterval(check, CHECK_MS);
    return () => window.clearInterval(timer);
  }, [idleMs, blocked, lastTouch]);

  const wake = useCallback(() => {
    lastTouch.current = Date.now();
    setAsleep(false);
  }, [lastTouch]);

  return { asleep, wake };
}

/** The mat around the photo: wide on a big screen, never less than a finger's width. */
const MAT = "clamp(1.75rem, 8vmin, 7rem)";

/**
 * The frame itself. Always mounted while it's set up (invisible and letting
 * taps through until it shows), so the photo is loaded and decoded before
 * the fade starts. It shows only once the photo has loaded: a missing photo
 * leaves the dashboard up rather than an empty mat.
 */
export function KioskFrame({ frame, asleep, onWake }: { frame: KioskFrameSettings; asleep: boolean; onWake: () => void }) {
  // The photo's shape once it has loaded, kept with its URL so a new photo starts unmeasured.
  const [loaded, setLoaded] = useState<{ src: string; ratio: number } | null>(null);
  const [guard, setGuard] = useState(false);
  const src = `/api/kiosk/frame-photo?v=${encodeURIComponent(frame.photoVersion)}`;
  const ratio = loaded?.src === src ? loaded.ratio : null;
  useEffect(() => {
    if (!guard) return;
    const timer = window.setTimeout(() => setGuard(false), WAKE_GUARD_MS);
    return () => window.clearTimeout(timer);
  }, [guard]);

  const showing = asleep && ratio !== null;
  const wake = () => { setGuard(true); onWake(); };
  return (
    <div
      role={showing ? "button" : undefined}
      aria-label={showing ? "Picture frame. Tap to wake the screen" : undefined}
      aria-hidden={!showing}
      tabIndex={showing ? 0 : -1}
      onPointerDown={showing ? wake : undefined}
      onKeyDown={showing ? wake : undefined}
      className="fixed inset-0 z-[60] flex cursor-none select-none items-center justify-center"
      style={{
        opacity: showing ? 1 : 0,
        visibility: showing || guard ? "visible" : "hidden",
        pointerEvents: showing || guard ? "auto" : "none",
        // A slow fade to the picture, a quick one back to the dashboard.
        transition: showing ? "opacity 1.6s ease-in-out, visibility 0s" : "opacity 0.35s ease-out, visibility 0s linear 0.35s",
        // A warm white mat, a touch darker towards the edges like paper in a frame.
        background: "radial-gradient(ellipse at center, #fbfaf7 0%, #f6f4ef 70%, #eeebe4 100%)",
        boxShadow: "inset 0 0 3rem rgb(0 0 0 / 0.07)",
      }}
    >
      <div
        className="relative"
        style={ratio ? {
          // As big as fits inside the mat, keeping the photo's own shape.
          aspectRatio: String(ratio),
          width: `min(calc(100vw - 2 * ${MAT}), calc((100dvh - 2 * ${MAT}) * ${ratio}))`,
          // The mat's cut: a thin white bevel, then a hairline.
          boxShadow: "0 0 0 3px #fff, 0 0 0 4px rgb(0 0 0 / 0.08), 0 1px 0 4px rgb(0 0 0 / 0.05)",
        } : { width: 1, height: 1 }}
      >
        <img
          src={src}
          alt=""
          draggable={false}
          decoding="async"
          onLoad={event => {
            const { naturalWidth: width, naturalHeight: height } = event.currentTarget;
            if (width > 0 && height > 0) setLoaded({ src, ratio: width / height });
          }}
          onError={() => setLoaded(null)}
          className="block h-full w-full object-cover"
        />
        {/* The picture sits just behind the mat: a soft shadow along its top and left edges. */}
        <span aria-hidden className="pointer-events-none absolute inset-0 shadow-[inset_0_2px_6px_rgb(0_0_0/0.28),inset_2px_0_4px_rgb(0_0_0/0.12)]" />
      </div>
    </div>
  );
}
