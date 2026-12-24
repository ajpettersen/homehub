// What HomeHub takes from one of Ring's push messages (lib/ringPushClient.ts
// decrypts them): which device, ring or motion, and when. Pure.
//
// Ring's message is Firebase's envelope whose `data` values are JSON text
// (the layout python-ring-doorbell and ring-client-api read since Ring's 2024
// change): `android_config.category` says what happened
// ("com.ring.pn.live-event.ding" / ".motion"), `data.device` names the device
// and `data.event.ding` the event. The older layout (`gcmData.ding`) is read
// too (`gcmData.action` says ring or motion). Everything else in it is dropped right here and never stored or
// logged: the location id, the snapshot id, the live-session data, Ring's own
// notification text, the event and correlation ids.

export type RingPushKind = "ring" | "motion";

export interface RingPushEvent {
  /** Ring's id for the device. Server-side only: it becomes a keyed hash before anything keeps it. */
  ringDeviceId: string;
  kind: RingPushKind;
  /** When it happened (ms). */
  at: number;
  /** Ring's name for the device, cleaned; null when the message had none. */
  name: string | null;
}

/** A push this late isn't news for a pop-up or a phone alert any more (history reads still show it). */
export const PUSH_MAX_AGE_MS = 10 * 60_000;
const MAX_FIELD_CHARS = 32 * 1024;

/** Whole numbers too long for a JS number (Ring's event ids are 64-bit) read as text, so nothing is rounded. */
function quoteLongNumbers(text: string): string {
  return text.replace(/([:[,]\s*)(-?\d{16,})(?=\s*[,}\]])/g, '$1"$2"');
}

function field(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === "object" && !Array.isArray(value)) return value as Record<string, unknown>;
  if (typeof value !== "string" || value.length > MAX_FIELD_CHARS) return null;
  for (const text of [quoteLongNumbers(value), value]) {
    try {
      const parsed = JSON.parse(text) as unknown;
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
    } catch {
      // The plain text next (in case quoting broke something inside a string).
    }
  }
  return null;
}

function object(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function deviceId(value: unknown): string | null {
  const id = typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? String(value) : typeof value === "string" ? value.trim() : "";
  return /^\d{1,20}$/.test(id) ? id : null;
}

function cleanName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  // Plain words only: nothing that looks like markup or a link survives.
  const text = value.replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
  return text && !/https?:|www\./i.test(text) ? text : null;
}

function timeOf(value: unknown): number | null {
  if (typeof value === "string" && value.trim()) {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
    const number = Number(value);
    if (Number.isFinite(number)) return timeOf(number);
    return null;
  }
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    // Seconds or milliseconds since 1970.
    return value < 1e11 ? value * 1000 : value;
  }
  return null;
}

function kindOfCategory(category: unknown): RingPushKind | null {
  if (typeof category !== "string") return null;
  if (category === "com.ring.pn.live-event.ding") return "ring";
  if (category === "com.ring.pn.live-event.motion") return "motion";
  return null;
}

/**
 * A ring or motion from one decrypted push, or null for anything else
 * (intercom, alarm, battery, a layout this doesn't know). `at` falls back to
 * now when the message has no usable time; a message older than
 * PUSH_MAX_AGE_MS (Google held it while the connection was down) is null.
 */
export function parseRingPush(message: unknown, now = Date.now()): RingPushEvent | null {
  const data = object(object(message)?.data);
  if (!data) return null;
  let event: Omit<RingPushEvent, "at"> & { at: number | null } | null = null;
  const config = field(data.android_config);
  if (config) {
    const kind = kindOfCategory(config.category);
    const body = field(data.data);
    const device = object(body?.device);
    const id = deviceId(device?.id);
    if (kind && id) {
      const happened = object(body?.event);
      const at = timeOf(object(happened?.ding)?.created_at) ?? timeOf(object(happened?.eventito)?.timestamp);
      event = { ringDeviceId: id, kind, at, name: cleanName(device?.name) };
    }
  } else {
    // The older layout: gcmData { action, ding { doorbot_id, created_at, device_name } }; the action says which.
    const gcm = field(data.gcmData);
    const ding = object(gcm?.ding);
    const id = deviceId(ding?.doorbot_id);
    const action = typeof gcm?.action === "string" ? gcm.action.toLowerCase() : "";
    const kind = action === "com.ring.push.handle_new_ding" ? "ring" : action === "com.ring.push.handle_new_motion" ? "motion" : null;
    if (kind && id) event = { ringDeviceId: id, kind, at: timeOf(ding?.created_at), name: cleanName(ding?.device_name ?? ding?.doorbot_description) };
  }
  if (!event) return null;
  let at = event.at ?? now;
  if (now - at > PUSH_MAX_AGE_MS) return null;
  // A clock a little ahead of ours: it happened now.
  if (at > now) at = now;
  return { ...event, at };
}
