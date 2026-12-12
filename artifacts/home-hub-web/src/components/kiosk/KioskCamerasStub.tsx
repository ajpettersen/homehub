import { useEffect, useState } from "react";
import { showKioskCamera } from "./KioskCameraView";

// STAND-IN for the Ring work's useKioskCameras() / openKioskCamera(key?), which
// it is adding with a kiosk route that lists the cameras a parent allowed for
// this screen. Same exports and shapes, so swapping is one import line in
// pages/Kiosk.tsx; then delete this file. Until then the list request
// fails, `cameras` stays empty and Home shows no Cameras tile.

export interface KioskCamera { key: string; name: string }

/** The last list, so openKioskCamera() knows what to offer. */
let known: KioskCamera[] = [];

export function useKioskCameras(): { cameras: KioskCamera[]; loading: boolean } {
  const [cameras, setCameras] = useState<KioskCamera[]>([]);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch("/api/kiosk/ring/cameras", { cache: "no-store" });
        const body = response.ok ? await response.json() as { cameras?: unknown } : null;
        const list = Array.isArray(body?.cameras)
          ? (body!.cameras as KioskCamera[]).filter(c => c && typeof c.key === "string" && typeof c.name === "string").slice(0, 8)
          : [];
        if (!cancelled) { known = list; setCameras(list); }
      } catch { /* no cameras shown */ }
      if (!cancelled) setLoading(false);
    })();
    return () => { cancelled = true; };
  }, []);
  return { cameras, loading };
}

/** Opens that camera, or with no key the picker (straight to the camera when there's only one). */
export function openKioskCamera(key?: string): void {
  const pick = key ? known.filter(camera => camera.key === key) : known;
  showKioskCamera(pick);
}
