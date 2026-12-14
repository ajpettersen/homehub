import { useEffect } from "react";
import { isWallScreenApp } from "@/lib/wallScreen";
import { CHECK_EVERY_MS, alertUpFrom, appChannelOffer, readBridge, shouldReport, warnFrom, type LastReport } from "@/lib/tabletBattery";

// Reads the wall tablet's battery from the HomeHub wall screen app and reports
// it (rules in lib/tabletBattery.ts), and passes the parents' warning
// temperature back to the app for its own amber banner. The app (8 and later)
// hands this page a private message channel after each load, to the main frame
// only and only on HomeHub's own address. Does nothing in a browser or an
// older app. Shows nothing.

let channel: MessagePort | null = null;
let answer: ((data: string) => void) | null = null;

// Listening from the start: the app offers the channel when the page has
// loaded, which can be before the wall screen is paired and this hook runs.
if (typeof window !== "undefined" && isWallScreenApp()) {
  window.addEventListener("message", event => {
    const port = appChannelOffer(event, window);
    if (!port) return;
    channel?.close();
    channel = port;
    port.onmessage = reply => {
      if (typeof reply.data === "string") answer?.(reply.data);
    };
  });
}

function askBattery(): Promise<string | null> {
  const port = channel;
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
      if (!channel || sending || document.hidden) return;
      sending = true;
      try {
        const reading = readBridge(await askBattery());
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
          if (told !== next && channel) {
            channel.postMessage(`warn:${next}`);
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
