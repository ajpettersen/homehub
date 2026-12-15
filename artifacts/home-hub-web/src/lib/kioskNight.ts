// What the page tells the wall screen app about dimming the tablet's backlight
// while the night clock is up (Settings → Wall screen → Dim at night; app 11
// and later, NightDim.java). The night clock's hours live in one place,
// `NIGHT_CLOCK` in lib/kioskFrame.ts (the verse and the picture frame use
// them too). Pure, so test:kiosk-night runs it in Node.

export interface NightDim {
  enabled: boolean;
  /** Backlight percent while the night clock is up, 1–30. */
  level: number;
}

export const NIGHT_DIM_DEFAULTS: Readonly<NightDim> = Object.freeze({ enabled: true, level: 8 });

/** The summary's `nightDim`, checked; an older server (no field) gets the defaults. */
export function nightDimFrom(value: unknown): NightDim {
  if (!value || typeof value !== "object") return { ...NIGHT_DIM_DEFAULTS };
  const { enabled, level } = value as { enabled?: unknown; level?: unknown };
  const good = typeof level === "number" && Number.isInteger(level) && level >= 1 && level <= 30;
  return { enabled: enabled !== false, level: good ? level : NIGHT_DIM_DEFAULTS.level };
}

/**
 * What the page says to the app: "night:on:N" while the night clock is up (dim to N percent), else
 * "night:off:N"; N is 0 when dimming is switched off, so the app's clock fallback stays off too.
 */
export function nightMessage(setting: NightDim, nightClockUp: boolean): string {
  if (!setting.enabled) return "night:off:0";
  return `night:${nightClockUp ? "on" : "off"}:${setting.level}`;
}

/** Repeated at least this often, so the app knows the page is alive (it goes by the clock after 3 minutes). */
export const NIGHT_REPEAT_MS = 60_000;

/** Whether to send now: a new message or channel at once, the same one again once a minute. */
export function shouldSendNight(message: string, port: unknown, sent: { message: string; port: unknown; at: number } | null, now: number): boolean {
  if (!sent || sent.message !== message || sent.port !== port) return true;
  return now - sent.at >= NIGHT_REPEAT_MS;
}
