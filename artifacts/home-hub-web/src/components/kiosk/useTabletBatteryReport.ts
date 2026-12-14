import { useEffect } from "react";
import { isWallScreenApp } from "@/lib/wallScreen";
import { CHECK_EVERY_MS, alertUpFrom, readBridge, shouldReport, warnFrom, type LastReport } from "@/lib/tabletBattery";
import { appChannel, onAppMessage } from "@/lib/wallAppBridge";
import { isWarm, setTabletWarm, tabletWarm } from "@/lib/tabletWarm";

// Reads the wall tablet's battery from the HomeHub wall screen app and reports
// it (rules in lib/tabletBattery.ts), and passes the parents' warning
// temperature back to the app for its own amber banner. The app (8 and later)
// hands this page a private message channel after each load, to the main frame
// only and only on HomeHub's own address; lib/wallAppBridge.ts (started by
// main.tsx, before this lazily loaded code exists) keeps it. Does nothing in a
// browser or an older app. Shows nothing.

let answer: ((data: string) => void) | null = null;
onAppMessage(data => answer?.(data));

function askBattery(): Promise<string | null> {
  const port = appChannel();
  if (!port) return Promise.resolve(null);
  return new Promise(resolve => {
    const timer = window.setTimeout(() => { answer = null; resolve(null); }, 3_000);
    answer = data => {
      if (!data.startsWith("battery:")) return;
      window.clearTimeout(timer);
      answer = null;
      resolve(data.slice("battery:".length));
    };
    port.postMessage("battery");
  });
}

export function useTabletBatteryReport(paired: boolean) {
  useEffect(() => {
    if (!paired || !isWallScreenApp()) return;
    let last: LastReport | null = null;
    let warnF = 113;
    let alertUp = false;
    let told: number | null = null;
    let sending = false;
    const check = async () => {
      if (!appChannel() || sending || document.hidden) return;
      sending = true;
      try {
        const reading = readBridge(await askBattery());
        // Optional extras (the falling snow behind Home) stop while the battery is warm.
        if (reading) setTabletWarm(isWarm(reading.temperatureF, warnF, tabletWarm()));
        const now = Date.now();
        if (!reading || !shouldReport(last, reading, now, warnF, alertUp)) return;
        // Counted as sent either way, so a failing server is asked at most once a minute.
        last = { at: now, reading };
        const response = await fetch("/api/kiosk/tablet-battery", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(reading),
          cache: "no-store",
        });
        if (!response.ok) return;
        const body = await response.json().catch(() => null);
        alertUp = alertUpFrom(body);
        const next = warnFrom(body);
        if (next !== null) {
          warnF = next;
          const port = appChannel();
          if (told !== next && port) {
            port.postMessage(`warn:${next}`);
            told = next;
          }
        }
      } catch {
        // Offline: try again on the next check.
      } finally {
        sending = false;
      }
    };
    void check();
    // The channel may arrive a moment after pairing; check again soon, then every minute.
    const soon = window.setTimeout(() => void check(), 5_000);
    const timer = window.setInterval(() => void check(), CHECK_EVERY_MS);
    return () => { window.clearTimeout(soon); window.clearInterval(timer); };
  }, [paired]);
}
