// The wall screen's night: the night clock's hours, and what the page tells
// the wall screen app about dimming the tablet's backlight (Settings → Wall
// screen → Dim at night; app 11 and later, NightDim.java). Pure, so
// test:kiosk-night runs it in Node.

/** The night clock's hours, on the screen's own clock: from 10 pm until 6 am. Anything that starts or stops
 *  with the night clock uses these (the app's fallback has the same hours in NightDim.isNight). */
export const NIGHT_CLOCK_FROM_HOUR = 22;
export const NIGHT_CLOCK_UNTIL_HOUR = 6;

/** Whether `now` is in the night clock's hours. */
export function isNightClockHour(now: Date): boolean {
  const hour = now.getHours();
  return hour >= NIGHT_CLOCK_FROM_HOUR || hour < NIGHT_CLOCK_UNTIL_HOUR;
}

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
