// The wall screen's picture frame: after no one has touched it for a while,
// it fades to one photo inside a white mat (like an art-mode TV) and wakes on
// a touch. The screen does the timing itself; this only says how long.

/** Minutes without a touch before the frame shows. 0 is off. */
export const FRAME_IDLE_CHOICES = [0, 1, 2, 5, 10, 15, 30, 60] as const;
export type FrameIdleMinutes = typeof FRAME_IDLE_CHOICES[number];

/** What uploading the first frame photo switches it on with. */
export const FRAME_DEFAULT_MINUTES: FrameIdleMinutes = 10;

export function parseIdleMinutes(value: unknown): FrameIdleMinutes | null {
  return typeof value === "number" && (FRAME_IDLE_CHOICES as readonly number[]).includes(value)
    ? value as FrameIdleMinutes
    : null;
}

export interface FrameSettings {
  idleMinutes: FrameIdleMinutes;
  /** Changes whenever the photo does; null with no photo. */
  photoVersion: string | null;
}

/** A saved row as settings. An unknown stored number reads as off. */
export function frameFromRow(row: { idleMinutes: number; photoUpdatedAt: Date | null; hasPhoto: boolean } | null | undefined): FrameSettings {
  if (!row) return { idleMinutes: 0, photoVersion: null };
  return {
    idleMinutes: parseIdleMinutes(row.idleMinutes) ?? 0,
    photoVersion: row.hasPhoto && row.photoUpdatedAt ? String(row.photoUpdatedAt.getTime()) : null,
  };
}

/** What the wall screen gets: nothing unless it's switched on and has a photo. */
export function frameForScreen(settings: FrameSettings): { idleMinutes: number; photoVersion: string } | null {
  if (settings.idleMinutes === 0 || !settings.photoVersion) return null;
  return { idleMinutes: settings.idleMinutes, photoVersion: settings.photoVersion };
}
