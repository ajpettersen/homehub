// Tells the wall screen app (9 and later) where its native Update button may
// sit without covering anything tappable on the page (lib/wallCornerSpot.ts),
// over the app's private message channel (lib/wallAppBridge.ts). Checked every
// 2 seconds while the page is showing; sent only when it changes. Elements
// marked data-wall-corner-avoid are kept clear too (the "Kiosk mode" label).
// Older apps ignore the message. Started by main.tsx, inside the app only.

import { appChannel } from "@/lib/wallAppBridge";
import { cornerMessage, pickCorner, type Box } from "@/lib/wallCornerSpot";
import { isWallScreenApp } from "@/lib/wallScreen";

const EVERY_MS = 2_000;
const BLOCKERS = "button,a[href],[role=button],input,select,textarea,[data-wall-corner-avoid]";

let started = false;
let sentOn: MessagePort | null = null;
let sent = "";

/** Whether the element is what's on top at its middle (not hidden under a full-screen view like the bus countdown). */
function onTop(element: Element, r: DOMRect): boolean {
  const x = Math.min(Math.max((r.left + r.right) / 2, 0), window.innerWidth - 1);
  const y = Math.min(Math.max((r.top + r.bottom) / 2, 0), window.innerHeight - 1);
  const hit = document.elementFromPoint(x, y);
  return hit !== null && (element === hit || element.contains(hit));
}

export function cornerBlockers(): Box[] {
  const boxes: Box[] = [];
  for (const element of document.querySelectorAll(BLOCKERS)) {
    const r = element.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0 || r.bottom <= 0 || r.top >= window.innerHeight) continue;
    // Marked ones always count (the "Kiosk mode" label lets taps through, so it's never "on top").
    if (!element.hasAttribute("data-wall-corner-avoid") && !onTop(element, r)) continue;
    boxes.push({ left: r.left, top: r.top, right: r.right, bottom: r.bottom });
  }
  return boxes;
}

function check(): void {
  const port = appChannel();
  if (!port || document.hidden) return;
  try {
    const message = cornerMessage(pickCorner(window.innerWidth, window.innerHeight, cornerBlockers()));
    // Again on a new channel: the app may have been rebuilt (its own corner starts at the default).
    if (message === sent && port === sentOn) return;
    port.postMessage(message);
    sent = message;
    sentOn = port;
  } catch {
    // Never let this break the screen.
  }
}

export function startWallAppCorner(): void {
  if (started || typeof window === "undefined" || !isWallScreenApp()) return;
  started = true;
  window.setInterval(check, EVERY_MS);
}
