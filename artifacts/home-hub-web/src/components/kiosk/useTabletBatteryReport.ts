import { useEffect } from "react";
import { CHECK_EVERY_MS, readBridge, shouldReport, warnFrom, type LastReport } from "@/lib/tabletBattery";

// Reads the wall tablet's battery from the HomeHub wall screen app and reports
// it (rules in lib/tabletBattery.ts); passes the parents' warning temperature
// back to the app for its own amber banner. Does nothing in a browser, or in
// an app from before the bridge. Shows nothing.

interface WallBridge {
  battery?: () => string;
  setHeatWarning?: (warnF: number) => void;
}

function bridge(): WallBridge | null {
  const found = (window as unknown as { HomeHubWall?: WallBridge }).HomeHubWall;
  return found && typeof found.battery === "function" ? found : null;
}

export function useTabletBatteryReport(paired: boolean) {
  useEffect(() => {
    if (!paired || !bridge()) return;
    let last: LastReport | null = null;
    let warnF = 113;
    let sending = false;
    const check = async () => {
      const app = bridge();
      if (!app || sending || document.hidden) return;
      let reading;
      try {
        reading = readBridge(app.battery?.());
      } catch {
        return;
      }
      const now = Date.now();
      if (!reading || !shouldReport(last, reading, now, warnF)) return;
      sending = true;
      try {
        const response = await fetch("/api/kiosk/tablet-battery", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(reading),
          cache: "no-store",
        });
        // Counted as sent either way, so a failing server is asked at most once a minute.
        last = { at: now, reading };
        if (!response.ok) return;
        const next = warnFrom(await response.json().catch(() => null));
        if (next !== null) {
          warnF = next;
          try { app.setHeatWarning?.(next); } catch { /* an older app: its own 113 °F */ }
        }
      } catch {
        last = { at: now, reading };
      } finally {
        sending = false;
      }
    };
    void check();
    const timer = window.setInterval(() => void check(), CHECK_EVERY_MS);
    return () => window.clearInterval(timer);
  }, [paired]);
}
