// The wall screen's timer-done alarm: which built-in sound, how loud, how
// long it rings, and whether it says which timer is done first. The screen
// synthesizes the sound itself (lib/kioskAudio.ts); only these choices are
// stored. Defaults are what the alarm always did. The web app keeps the same
// lists in its lib/kioskTimerAlarm.ts.

export const TIMER_ALARM_SOUNDS = ["beep", "chime", "bells", "rising"] as const;
export const TIMER_ALARM_VOLUMES = ["quiet", "normal", "loud"] as const;
export const TIMER_ALARM_RING_SECONDS = [30, 60, 120, 300] as const;

export type TimerAlarmSound = typeof TIMER_ALARM_SOUNDS[number];
export type TimerAlarmVolume = typeof TIMER_ALARM_VOLUMES[number];

export interface KioskTimerAlarmSettings {
  sound: TimerAlarmSound;
  volume: TimerAlarmVolume;
  ringSeconds: number;
  sayDone: boolean;
}

export const TIMER_ALARM_DEFAULTS: KioskTimerAlarmSettings = { sound: "beep", volume: "loud", ringSeconds: 300, sayDone: true };

function oneOf<T extends string | number>(list: readonly T[], value: unknown): value is T {
  return (list as readonly unknown[]).includes(value);
}

/** A saved row (or a request body) as settings, or null if anything isn't one of the choices. */
export function parseTimerAlarmSettings(value: { sound?: unknown; volume?: unknown; ringSeconds?: unknown; sayDone?: unknown } | null | undefined): KioskTimerAlarmSettings | null {
  if (!value || typeof value !== "object") return null;
  const { sound, volume, ringSeconds, sayDone } = value;
  if (!oneOf(TIMER_ALARM_SOUNDS, sound) || !oneOf(TIMER_ALARM_VOLUMES, volume)) return null;
  if (!oneOf(TIMER_ALARM_RING_SECONDS, ringSeconds) || typeof sayDone !== "boolean") return null;
  return { sound, volume, ringSeconds, sayDone };
}
