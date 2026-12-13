// Frame mode: on a schedule the wall screen shows one photo in a white mat
// instead of the dashboard (Settings → Wall screen → Frame mode). The server
// only stores the rule; the screen applies it to its own clock, like the
// light & dark setting.

export interface KioskFrameSettings {
  enabled: boolean;
  /** Days the frame starts on, Sunday = 1 … Saturday = 64. */
  days: number;
  /** "HH:MM" on the screen's clock. A span past midnight belongs to the day it starts. */
  from: string;
  until: string;
}

export const ALL_DAYS = 127;
export const FRAME_DEFAULTS: KioskFrameSettings = { enabled: false, days: ALL_DAYS, from: "22:00", until: "06:00" };

function clock(value: unknown): string | null {
  return typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value) ? value : null;
}

/** A request body (or a saved row) as settings, or null if it isn't valid. */
export function parseFrameSettings(value: { enabled?: unknown; days?: unknown; from?: unknown; until?: unknown } | null | undefined): KioskFrameSettings | null {
  if (!value || typeof value.enabled !== "boolean") return null;
  const { days } = value;
  if (typeof days !== "number" || !Number.isInteger(days) || days < 1 || days > ALL_DAYS) return null;
  const from = clock(value.from);
  const until = clock(value.until);
  if (!from || !until || from === until) return null;
  return { enabled: value.enabled, days, from, until };
}
