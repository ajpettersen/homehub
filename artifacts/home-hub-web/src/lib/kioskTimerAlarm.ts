// How the wall screen's timer-done alarm sounds (Settings → Wall screen →
// Timer alarm). Same lists as the server's lib/kioskTimerAlarm.ts; the
// defaults are what the alarm always did.

export type TimerAlarmSound = "beep" | "chime" | "bells" | "rising";
export type TimerAlarmVolume = "quiet" | "normal" | "loud";

export interface KioskTimerAlarm {
  sound: TimerAlarmSound;
  volume: TimerAlarmVolume;
  ringSeconds: number;
  sayDone: boolean;
}

export const TIMER_ALARM_DEFAULTS: KioskTimerAlarm = { sound: "beep", volume: "loud", ringSeconds: 300, sayDone: true };

export const TIMER_ALARM_SOUND_CHOICES: { value: TimerAlarmSound; label: string; description: string }[] = [
  { value: "beep", label: "Alarm beep", description: "Loud, fast beeps, like an alarm clock" },
  { value: "chime", label: "Chime", description: "A bright three-note chime" },
  { value: "bells", label: "Gentle bells", description: "Soft bells, slower" },
  { value: "rising", label: "Rising tone", description: "A tone that climbs, again and again" },
];

export const TIMER_ALARM_VOLUME_CHOICES: { value: TimerAlarmVolume; label: string }[] = [
  { value: "quiet", label: "Quiet" },
  { value: "normal", label: "Normal" },
  { value: "loud", label: "Loud" },
];

export const TIMER_ALARM_RING_CHOICES: { value: number; label: string }[] = [
  { value: 30, label: "30 seconds" },
  { value: 60, label: "1 minute" },
  { value: 120, label: "2 minutes" },
  { value: 300, label: "5 minutes" },
];

/** What the summary sent, or the defaults for anything missing or unknown (an older server, say). */
export function timerAlarmFrom(value: Partial<KioskTimerAlarm> | null | undefined): KioskTimerAlarm {
  const sound = TIMER_ALARM_SOUND_CHOICES.some(choice => choice.value === value?.sound) ? value!.sound! : TIMER_ALARM_DEFAULTS.sound;
  const volume = TIMER_ALARM_VOLUME_CHOICES.some(choice => choice.value === value?.volume) ? value!.volume! : TIMER_ALARM_DEFAULTS.volume;
  const ringSeconds = TIMER_ALARM_RING_CHOICES.some(choice => choice.value === value?.ringSeconds) ? value!.ringSeconds! : TIMER_ALARM_DEFAULTS.ringSeconds;
  const sayDone = typeof value?.sayDone === "boolean" ? value.sayDone : TIMER_ALARM_DEFAULTS.sayDone;
  return { sound, volume, ringSeconds, sayDone };
}
