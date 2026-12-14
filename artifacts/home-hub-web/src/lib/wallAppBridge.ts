// The private message channel the HomeHub wall screen app (Android, 8 and
// later) hands this page, for the tablet's battery reading
// (components/kiosk/useTabletBatteryReport.ts).
//
// The app posts the channel when the page has loaded (WebView's
// onPageFinished). The wall screen itself is a lazily loaded chunk that often
// arrives after that, so listening from there missed the offer and the tablet
// never sent a reading (2026-12-13: no reports at all in production). This
// module is started by main.tsx, so the listener exists before the page's load
// event; it keeps the newest channel for whoever asks later. The app (9 and
// later) also offers it again a few times after load.
//
// When nothing arrives within BRIDGE_WAIT_MS of load, or an offer is refused,
// the screen says so once through its crash reports (/api/kiosk/client-error),
// since nobody watches the tablet's console. Never any values.

import { createAppBridge, type AppBridge, type BridgeProblem } from "@/lib/tabletBattery";
import { reportKioskError } from "@/lib/kioskCrashReport";
import { isWallScreenApp } from "@/lib/wallScreen";

/** How long after load the app's channel should have arrived (app 9 offers it again at 2, 10 and 30 s). */
export const BRIDGE_WAIT_MS = 45_000;

let bridge: AppBridge | null = null;
const early = new Set<(data: string) => void>();

/** Starts listening, once, and only inside the wall screen app. Called by main.tsx before anything else. */
export function startWallAppBridge(): void {
  if (bridge || typeof window === "undefined" || !isWallScreenApp()) return;
  bridge = createAppBridge(window, window, reportBridgeProblem, BRIDGE_WAIT_MS);
  for (const listener of early) bridge.onMessage(listener);
  early.clear();
}

/** The newest channel from the app, or null (not the wall app, an app before 8, or not here yet). */
export function appChannel(): MessagePort | null {
  return bridge?.port() ?? null;
}

/** Messages from the app on whichever channel is current. */
export function onAppMessage(listener: (data: string) => void): void {
  if (bridge) bridge.onMessage(listener);
  else early.add(listener);
}

function reportBridgeProblem(problem: BridgeProblem): void {
  const message = problem === "missing"
    ? "No message channel from the wall screen app within 45 s of load (needs app 8 or later)"
    : "Refused a message channel offer that didn't come from the wall screen app";
  reportKioskError("bridge", Object.assign(new Error(message), { name: "TabletBridge", stack: "" }));
}
