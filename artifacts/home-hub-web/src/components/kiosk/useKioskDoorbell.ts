// Someone rang a doorbell (GET /api/kiosk/ring/doorbell): the parents' doorbell watch already noticed it
// (lib/parentAlertsRing.ts on the server); this only asks the server what it remembers, never Ring.
// The answer is null, or one ring from the last two minutes: an opaque id, and a camera key and name only
// for a doorbell a parent allowed on the wall screen. Asked every 20 s while the page is visible.

import { useEffect, useState } from "react";
import type { DoorbellLike } from "@/lib/kioskPopups";

const DOORBELL_POLL_MS = 20_000;

function readDoorbell(value: unknown): DoorbellLike | null {
  const found = (value as { doorbell?: unknown } | null)?.doorbell as Partial<DoorbellLike> | null | undefined;
  if (!found || typeof found.id !== "string" || typeof found.at !== "string") return null;
  return {
    id: found.id,
    at: found.at,
    cameraKey: typeof found.cameraKey === "string" ? found.cameraKey : null,
    name: typeof found.name === "string" ? found.name : null,
  };
}

export function useKioskDoorbell(enabled: boolean): DoorbellLike | null {
  const [doorbell, setDoorbell] = useState<DoorbellLike | null>(null);
  useEffect(() => {
    if (!enabled) { setDoorbell(null); return; }
    let stopped = false;
    let timer = 0;
    const check = async () => {
      if (document.visibilityState === "visible") {
        try {
          const response = await fetch("/api/kiosk/ring/doorbell", { cache: "no-store" });
          if (!stopped && response.ok) setDoorbell(readDoorbell(await response.json()));
        } catch { /* offline: the next check */ }
      }
      if (!stopped) timer = window.setTimeout(() => void check(), DOORBELL_POLL_MS);
    };
    void check();
    return () => { stopped = true; window.clearTimeout(timer); };
  }, [enabled]);
  return doorbell;
}
