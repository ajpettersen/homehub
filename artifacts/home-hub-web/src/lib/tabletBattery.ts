// The wall tablet's battery temperature, read from the HomeHub wall screen
// app (the Android wrapper's message channel, app 8 and later) and sent to
// the server for parents' heat alert and "how hot is the tablet?"
// (POST /api/kiosk/tablet-battery, api-server lib/tabletHeat.ts). Nothing is
// shown on the wall screen: the tablet draws its own amber banner. Pure, so
// test:tablet-battery runs it in Node.

export type ChargingState = "charging" | "full" | "not_charging" | "on_battery";

export interface BatteryReading {
  temperatureF: number;
  percent: number | null;
  charging: ChargingState | null;
}

/** What the bridge says, checked: a JSON object from the app. Anything else is no reading. */
export function readBridge(raw: unknown): BatteryReading | null {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 500) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const value = parsed as Record<string, unknown>;
  const temperatureF = value.temperatureF;
  if (typeof temperatureF !== "number" || !Number.isFinite(temperatureF) || temperatureF < -4 || temperatureF > 158) return null;
  const percent = typeof value.percent === "number" && Number.isInteger(value.percent) && value.percent >= 0 && value.percent <= 100 ? value.percent : null;
  const charging = value.charging === "charging" || value.charging === "full" || value.charging === "not_charging" || value.charging === "on_battery" ? value.charging : null;
  return { temperatureF: Math.round(temperatureF * 10) / 10, percent, charging };
}

export const CHECK_EVERY_MS = 60_000;
// A little under the minute between checks, so a check that runs a few ms early still sends.
export const MIN_GAP_MS = 50_000;
export const STEADY_EVERY_MS = 10 * 60_000;
export const CHANGE_F = 1;
/** Within this much under the warning (the clear point and up), report every minute so the alert can start and end on time. */
export const NEAR_WARNING_F = 2;

export interface LastReport {
  at: number;
  reading: BatteryReading;
}

/**
 * Whether to send this reading: never twice within MIN_GAP_MS; otherwise when
 * it's the first, the temperature moved by 1 °F or more, charging changed,
 * 10 minutes passed, it's near or over the warning temperature, or the
 * parents' alert is up (so it clears as soon as the tablet has cooled).
 */
export function shouldReport(last: LastReport | null, reading: BatteryReading, now: number, warnF: number, alertUp = false): boolean {
  if (!last) return true;
  const gap = now - last.at;
  if (gap < MIN_GAP_MS) return false;
  if (Math.abs(reading.temperatureF - last.reading.temperatureF) >= CHANGE_F) return true;
  if (reading.charging !== last.reading.charging) return true;
  if (gap >= STEADY_EVERY_MS || alertUp) return true;
  return reading.temperatureF >= warnF - NEAR_WARNING_F;
}

/** Whether the server's answer says the parents' heat alert is up. */
export function alertUpFrom(body: unknown): boolean {
  return (body as { alertUp?: unknown } | null)?.alertUp === true;
}

/** The warning temperature from the server's answer, if it's a sensible one. */
export function warnFrom(body: unknown): number | null {
  const warnF = (body as { warnF?: unknown } | null)?.warnF;
  return typeof warnF === "number" && Number.isInteger(warnF) && warnF >= 104 && warnF <= 122 ? warnF : null;
}

/**
 * The app's offer of its message channel, or null for anything else. The app
 * posts "homehub-wall" with one port from outside the page (no source window);
 * a message from an iframe or another window has a source and is ignored.
 */
export function appChannelOffer(
  event: { data: unknown; ports: ReadonlyArray<MessagePort>; source: unknown },
  self: unknown,
): MessagePort | null {
  if (event.data !== "homehub-wall" || event.ports.length !== 1) return null;
  if (event.source !== null && event.source !== self) return null;
  return event.ports[0];
}

/** Why the app's channel isn't there, for the screen's crash report: one word, never values. */
export type BridgeProblem = "missing" | "refused";

export interface BridgeTarget {
  addEventListener(type: "message", listener: (event: { data: unknown; ports: ReadonlyArray<MessagePort>; source: unknown }) => void): void;
  setTimeout(handler: () => void, ms: number): unknown;
}

export interface AppBridge {
  /** The newest channel from the app, or null. */
  port(): MessagePort | null;
  /** Messages from the app on whichever channel is current. Returns the cleanup. */
  onMessage(listener: (data: string) => void): () => void;
}

/**
 * Listens for the app's channel offers on `target` (the window): keeps the newest (the app closes its
 * end of an older one when it offers again), hands its string messages to every listener, and calls
 * `report` once if an offer shaped like the app's is refused, or nothing arrived within `waitMs`.
 */
export function createAppBridge(target: BridgeTarget, self: unknown, report: (problem: BridgeProblem) => void, waitMs: number): AppBridge {
  let current: MessagePort | null = null;
  let refusedSaid = false;
  const listeners = new Set<(data: string) => void>();
  target.addEventListener("message", event => {
    const offered = appChannelOffer(event, self);
    if (!offered) {
      if (event.data === "homehub-wall" && !refusedSaid) {
        refusedSaid = true;
        report("refused");
      }
      return;
    }
    if (current && current !== offered) current.close();
    current = offered;
    offered.onmessage = reply => {
      if (typeof reply.data !== "string") return;
      for (const listener of listeners) listener(reply.data);
    };
  });
  target.setTimeout(() => {
    if (!current) report("missing");
  }, waitMs);
  return {
    port: () => current,
    onMessage(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}
