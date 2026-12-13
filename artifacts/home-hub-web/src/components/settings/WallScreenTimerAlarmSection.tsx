import { useEffect, useState } from "react";
import { Check, Loader2, Play, Square } from "lucide-react";
import { previewTimerAlarm, stopTimerAlarmPreview } from "@/lib/kioskAudio";
import {
  TIMER_ALARM_RING_CHOICES, TIMER_ALARM_SOUND_CHOICES, TIMER_ALARM_VOLUME_CHOICES, timerAlarmFrom, type KioskTimerAlarm,
} from "@/lib/kioskTimerAlarm";

/**
 * Settings → Wall screen → Timer alarm: how the wall screen rings when a
 * timer runs out. Each change saves straight away; Preview plays it here.
 */
export function WallScreenTimerAlarmSection() {
  const [saved, setSaved] = useState<KioskTimerAlarm | null>(null);
  const [alarm, setAlarm] = useState<KioskTimerAlarm | null>(null);
  const [busy, setBusy] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/household/kiosk-timer-alarm", { cache: "no-store" })
      .then(response => response.ok ? response.json() as Promise<KioskTimerAlarm> : Promise.reject())
      .then(body => {
        if (cancelled) return;
        const found = timerAlarmFrom(body);
        setSaved(found);
        setAlarm(found);
      })
      .catch(() => { if (!cancelled) setMessage({ error: true, text: "Couldn't load this setting." }); });
    return () => { cancelled = true; stopTimerAlarmPreview(); };
  }, []);

  const save = async (next: KioskTimerAlarm) => {
    if (busy) return;
    setAlarm(next);
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch("/api/household/kiosk-timer-alarm", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(next),
      });
      const body = await response.json().catch(() => null) as (KioskTimerAlarm & { error?: string }) | null;
      if (!response.ok || !body) throw new Error(body?.error ?? "Couldn't save that. Please try again.");
      const found = timerAlarmFrom(body);
      setSaved(found);
      setAlarm(found);
      setMessage({ error: false, text: "Saved. The wall screen picks it up within a minute." });
    } catch (err) {
      setAlarm(saved);
      setMessage({ error: true, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const preview = () => {
    if (!alarm) return;
    if (playing) { stopTimerAlarmPreview(); setPlaying(false); return; }
    setPlaying(true);
    void previewTimerAlarm(alarm).finally(() => setPlaying(false));
  };

  if (!alarm) {
    return message
      ? <p role="alert" className="text-sm font-semibold text-destructive">{message.text}</p>
      : <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>;
  }
  const chip = (active: boolean) => `min-h-11 rounded-lg border px-4 text-sm font-semibold transition-colors disabled:opacity-70 ${active ? "border-primary/50 bg-primary/10 text-foreground" : "border-border bg-background text-muted-foreground hover:bg-muted"}`;
  return (
    <div className="space-y-5">
      <p className="text-sm text-muted-foreground">What the wall screen plays when a timer runs out. It rings over a big "Timer done" screen until someone taps Stop.</p>

      <div className="space-y-2">
        <p className="text-sm font-bold">Sound</p>
        <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Timer alarm sound">
          {TIMER_ALARM_SOUND_CHOICES.map(choice => {
            const active = alarm.sound === choice.value;
            return (
              <button
                key={choice.value}
                type="button"
                role="radio"
                aria-checked={active}
                disabled={busy}
                onClick={() => void save({ ...alarm, sound: choice.value })}
                className={`flex min-h-14 items-center gap-3 rounded-xl border px-4 py-3 text-left transition-colors disabled:opacity-70 ${active ? "border-primary/50 bg-primary/10" : "border-border bg-background hover:bg-muted"}`}
              >
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-bold text-foreground">{choice.label}</span>
                  <span className="block text-xs text-muted-foreground">{choice.description}</span>
                </span>
                {active && <Check className="h-4 w-4 text-primary" />}
              </button>
            );
          })}
        </div>
      </div>

      <div className="space-y-2">
        <p className="text-sm font-bold">Volume</p>
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Timer alarm volume">
          {TIMER_ALARM_VOLUME_CHOICES.map(choice => (
            <button key={choice.value} type="button" role="radio" aria-checked={alarm.volume === choice.value} disabled={busy}
              onClick={() => void save({ ...alarm, volume: choice.value })} className={chip(alarm.volume === choice.value)}>
              {choice.label}
            </button>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">On top of the tablet's own volume.</p>
      </div>

      <div className="space-y-2">
        <p className="text-sm font-bold">Rings for</p>
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="How long the timer alarm rings">
          {TIMER_ALARM_RING_CHOICES.map(choice => (
            <button key={choice.value} type="button" role="radio" aria-checked={alarm.ringSeconds === choice.value} disabled={busy}
              onClick={() => void save({ ...alarm, ringSeconds: choice.value })} className={chip(alarm.ringSeconds === choice.value)}>
              {choice.label}
            </button>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">Then it stops on its own.</p>
      </div>

      <label className="flex items-center gap-3 text-sm font-semibold">
        <input type="checkbox" className="h-5 w-5 accent-primary" checked={alarm.sayDone} disabled={busy}
          onChange={event => void save({ ...alarm, sayDone: event.target.checked })} />
        Say which timer is done first ("The pasta timer is done.")
      </label>

      <div className="flex flex-wrap items-center gap-3">
        <button type="button" onClick={preview}
          className="flex h-11 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-bold text-primary-foreground">
          {playing ? <><Square className="h-4 w-4" /> Stop</> : <><Play className="h-4 w-4" /> Preview</>}
        </button>
        <span className="text-xs text-muted-foreground">Plays a few seconds here, in this browser's voice.</span>
        {busy && <Loader2 className="h-4 w-4 animate-spin text-primary" />}
      </div>
      {message && <p role={message.error ? "alert" : "status"} className={`text-sm font-semibold ${message.error ? "text-destructive" : "text-emerald-700 dark:text-emerald-400"}`}>{message.text}</p>}
    </div>
  );
}
