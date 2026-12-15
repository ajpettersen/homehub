// Tells the wall screen app (11 and later) when the night clock is up, so it
// can turn the tablet's backlight down (Settings → Wall screen → Dim at night;
// lib/kioskNight.ts has the message). Over the app's private channel
// (lib/wallAppBridge.ts): at once on every change, and again every minute so
// the app knows the page is alive. Older apps ignore it. Started by main.tsx,
// inside the app only; the night clock and the summary set what it says.

import { appChannel } from "@/lib/wallAppBridge";
import { NIGHT_DIM_DEFAULTS, nightMessage, shouldSendNight, type NightDim } from "@/lib/kioskNight";
import { isWallScreenApp } from "@/lib/wallScreen";

const CHECK_MS = 10_000;

let started = false;
let setting: NightDim = { ...NIGHT_DIM_DEFAULTS };
let nightClockUp = false;
let sent: { message: string; port: MessagePort; at: number } | null = null;

function send(): void {
  if (!started) return;
  const port = appChannel();
  if (!port) return;
  const message = nightMessage(setting, nightClockUp);
  const now = Date.now();
  if (!shouldSendNight(message, port, sent, now)) return;
  try {
    port.postMessage(message);
    sent = { message, port, at: now };
  } catch {
    // Never let this break the screen; the app goes by the clock.
  }
}

/** Settings → Wall screen → Dim at night, from the summary. */
export function setWallNightSetting(next: NightDim): void {
  if (next.enabled === setting.enabled && next.level === setting.level) return;
  setting = { ...next };
  send();
}

/** Whether the night clock is on screen (the night clock itself says so while it's mounted). */
export function setWallNightClock(up: boolean): void {
  if (up === nightClockUp) return;
  nightClockUp = up;
  send();
}

export function startWallAppNight(): void {
  if (started || typeof window === "undefined" || !isWallScreenApp()) return;
  started = true;
  window.setInterval(send, CHECK_MS);
  send();
}
