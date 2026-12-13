// The wall screen's picture frame (Settings → Wall screen → Picture frame):
// one photo shown whole in a warm mat, like a framed print. It comes up after
// a while with no touch, and/or during set hours. The server only stores the
// rules; the screen applies them to its own clock, like light & dark.

/** Minutes without a touch before the frame shows. 0 is never. */
export const FRAME_IDLE_CHOICES = [0, 1, 2, 5, 10, 15, 30, 60] as const;
export type FrameIdleMinutes = typeof FRAME_IDLE_CHOICES[number];

/** What the first photo switches the idle timing on with, when nothing else is on. */
export const FRAME_DEFAULT_MINUTES: FrameIdleMinutes = 10;

export const ALL_DAYS = 127;

export interface FrameSchedule {
  on: boolean;
  /** Days the frame starts on, Sunday = 1 … Saturday = 64 (the reminders' mask). */
  days: number;
  /** "HH:MM" on the screen's clock. A span past midnight belongs to the day it starts. */
  from: string;
  until: string;
}

export const SCHEDULE_DEFAULTS: FrameSchedule = { on: false, days: ALL_DAYS, from: "22:00", until: "06:00" };

export interface FrameSettings {
  idleMinutes: FrameIdleMinutes;
  schedule: FrameSchedule;
  /** Changes whenever the photo does; null with no photo. */
  photoVersion: string | null;
}

export function parseIdleMinutes(value: unknown): FrameIdleMinutes | null {
  return typeof value === "number" && (FRAME_IDLE_CHOICES as readonly number[]).includes(value)
    ? value as FrameIdleMinutes
    : null;
}

function clock(value: unknown): string | null {
  return typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value) ? value : null;
}

/** A request body's (or saved row's) schedule, or null if it isn't valid. */
export function parseSchedule(value: unknown): FrameSchedule | null {
  if (!value || typeof value !== "object") return null;
  const { on, days, from, until } = value as Record<string, unknown>;
  if (typeof on !== "boolean") return null;
  if (typeof days !== "number" || !Number.isInteger(days) || days < 1 || days > ALL_DAYS) return null;
  const start = clock(from);
  const end = clock(until);
  if (!start || !end || start === end) return null;
  return { on, days, from: start, until: end };
}

export interface FrameRow {
  idleMinutes: number;
  scheduleOn: boolean;
  days: number;
  frameFrom: string;
  frameUntil: string;
  photoUpdatedAt: Date | null;
  hasPhoto: boolean;
}

/** A saved row as settings. Anything unexpected reads as off rather than an odd timing. */
export function frameFromRow(row: FrameRow | null | undefined): FrameSettings {
  if (!row) return { idleMinutes: 0, schedule: { ...SCHEDULE_DEFAULTS }, photoVersion: null };
  return {
    idleMinutes: parseIdleMinutes(row.idleMinutes) ?? 0,
    schedule: parseSchedule({ on: row.scheduleOn, days: row.days, from: row.frameFrom, until: row.frameUntil }) ?? { ...SCHEDULE_DEFAULTS },
    photoVersion: row.hasPhoto && row.photoUpdatedAt ? String(row.photoUpdatedAt.getTime()) : null,
  };
}

export interface ScreenFrame {
  /** 0: no idle timing. */
  idleMinutes: number;
  /** Null: no schedule. */
  schedule: { days: number; from: string; until: string } | null;
  photoVersion: string;
}

/** What the wall screen gets: nothing unless there's a photo and something that brings it up. */
export function frameForScreen(settings: FrameSettings): ScreenFrame | null {
  if (!settings.photoVersion) return null;
  const schedule = settings.schedule.on ? { days: settings.schedule.days, from: settings.schedule.from, until: settings.schedule.until } : null;
  if (settings.idleMinutes === 0 && !schedule) return null;
  return { idleMinutes: settings.idleMinutes, schedule, photoVersion: settings.photoVersion };
}
