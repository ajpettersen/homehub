import { FitText } from "./KioskFitText";
import { useCallback, useEffect, useRef, useState } from "react";
import { BellOff, Minus, Plus, Timer, Trash2, Volume2, X } from "lucide-react";
import { kioskAudioLocked, speak, startAlarm, stopAlarm, stopSpeaking } from "@/lib/kioskAudio";
import { TIMER_ALARM_DEFAULTS, type KioskTimerAlarm } from "@/lib/kioskTimerAlarm";
import { adjustTimer, canTakeOff, doneLine, nextTimerNumber, ringingTitle, timerAriaName, timerTitle } from "@/lib/kioskTimerMath";

// Timers live only on this screen (in localStorage, so a reload keeps them).
// Nothing about them goes to the server.

export type { KioskTimer } from "@/lib/kioskTimerMath";
import type { KioskTimer } from "@/lib/kioskTimerMath";

const STORAGE_KEY = "kiosk-timers";
export const MAX_TIMERS = 6;
/** A finished timer rings at most this long (the longest choice in Settings), then gives up on its own. */
const RING_FOR_MS = 5 * 60_000;
/** Longest wait for "The timer is done" to be said before the alarm starts anyway. */
const SPEECH_FIRST_MS = 5_000;

function readTimers(): KioskTimer[] {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]") as KioskTimer[];
    // Drop anything that finished long ago (the screen was off, say).
    return Array.isArray(stored) ? stored.filter(timer => Date.now() - timer.endsAt < RING_FOR_MS) : [];
  } catch {
    return [];
  }
}

export function useKioskTimers() {
  const [timers, setTimers] = useState<KioskTimer[]>(readTimers);
  useEffect(() => { localStorage.setItem(STORAGE_KEY, JSON.stringify(timers)); }, [timers]);

  const start = useCallback((minutes: number, label: string) => {
    const durationMs = Math.round(minutes * 60_000);
    setTimers(current => [...current, { id: crypto.randomUUID(), label, durationMs, endsAt: Date.now() + durationMs, number: nextTimerNumber(current, label) }].slice(-MAX_TIMERS));
  }, []);
  const remove = useCallback((id: string) => setTimers(current => current.filter(timer => timer.id !== id)), []);
  /** Adds (or, with a negative `deltaMs`, takes off) time; see adjustTimer. */
  const adjust = useCallback((id: string, deltaMs: number) => setTimers(current => current.map(timer => timer.id === id
    ? adjustTimer(timer, deltaMs, Date.now())
    : timer)), []);
  return { timers, start, remove, adjust };
}

export function useTick(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [active]);
  return now;
}

function countdown(ms: number): string {
  const totalSeconds = Math.max(0, Math.ceil(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const mmss = `${String(minutes).padStart(hours ? 2 : 1, "0")}:${String(seconds).padStart(2, "0")}`;
  return hours ? `${hours}:${mmss}` : mmss;
}

function minutesLabel(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  return minutes >= 60 && minutes % 60 === 0 ? `${minutes / 60} hour${minutes === 60 ? "" : "s"}` : `${minutes} minute${minutes === 1 ? "" : "s"}`;
}

/** Fixed heights and the narrowest a card may get, for fitting timers on Home. */
export const TIMER_CARD = {
  big: { height: 96, minWidth: 240 },
  small: { height: 72, minWidth: 180 },
};
export type TimerCardSize = keyof typeof TIMER_CARD;

/** How Home lays out its timers in `width` × at most `room`: columns, card size, and how many fit. */
export function fitTimers(count: number, width: number, room: number, gap: number): { cols: number; size: TimerCardSize; shown: number; height: number } | null {
  if (count === 0) return null;
  for (const size of ["big", "small"] as const) {
    const fit = Math.max(1, Math.min(count, Math.floor((width + gap) / (TIMER_CARD[size].minWidth + gap))));
    const rows = Math.ceil(count / fit);
    // Even rows (six as 3 + 3, not 5 + 1): same height, wider cards, longer names.
    const cols = Math.ceil(count / rows);
    const height = rows * TIMER_CARD[size].height + (rows - 1) * gap;
    if (height <= room) return { cols, size, shown: count, height };
  }
  // Too many for the room: as many small cards as fit, the last slot saying how many more.
  const cols = Math.max(1, Math.floor((width + gap) / (TIMER_CARD.small.minWidth + gap)));
  const rows = Math.max(1, Math.floor((room + gap) / (TIMER_CARD.small.height + gap)));
  return { cols, size: "small", shown: Math.max(1, rows * cols - 1), height: rows * TIMER_CARD.small.height + (rows - 1) * gap };
}

/**
 * Running timers on Home: a big countdown each, with its name and a cancel
 * button, in a grid that fits the space Home gives it.
 */
export function TimerGrid({ timers, onRemove, onOpen, cols, size, shown, glass }: {
  timers: KioskTimer[]; onRemove: (id: string) => void; cols: number; size: TimerCardSize; shown: number;
  /** Tapping a card opens that timer big (TimerFocus). */
  onOpen: (id: string) => void;
  /** The wall screen's frosted-glass panel classes. */
  glass: string;
}) {
  const now = useTick(timers.length > 0);
  const sorted = [...timers].sort((a, b) => a.endsAt - b.endsAt);
  const visible = sorted.slice(0, shown);
  const hidden = sorted.length - visible.length;
  const big = size === "big";
  return (
    <ul className="grid shrink-0 gap-3" style={{ gridTemplateColumns: `repeat(${cols},minmax(0,1fr))` }} aria-label="Timers">
      {visible.map(timer => {
        const left = timer.endsAt - now;
        const done = left <= 0;
        const progress = Math.min(1, Math.max(0, 1 - left / timer.durationMs));
        return (
          <li
            key={timer.id}
            role="button"
            tabIndex={0}
            aria-label={`${timerAriaName(timer)}: open it big`}
            onClick={() => onOpen(timer.id)}
            onKeyDown={event => { if (event.key === "Enter" || event.key === " ") onOpen(timer.id); }}
            style={{ height: TIMER_CARD[size].height, containerType: "inline-size" }}
            className={`relative flex min-w-0 cursor-pointer items-center gap-3 overflow-hidden rounded-[1.75rem] active:opacity-80 ${big ? "pl-5 pr-3" : "pl-4 pr-2"} ${glass}`}
          >
            <div className="min-w-0 flex-1">
              <p className={`flex items-center gap-2 font-semibold uppercase tracking-[0.12em] text-muted-foreground ${big ? "text-sm" : "text-xs"}`}>
                <Timer className={`shrink-0 text-primary ${big ? "h-5 w-5" : "h-4 w-4"}`} />
                <FitText min={0.8}>{timerTitle(timer)}</FitText>
              </p>
              {/* As big as the card's width allows beside the cancel button, so "1:05:00" fits too. */}
              <p
                className={`kiosk-clock whitespace-nowrap leading-none ${big ? "mt-1" : "mt-0.5"} ${done ? "text-primary" : ""}`}
                style={{ fontSize: `min(${big ? "3rem" : "2rem"}, calc((100cqw - ${big ? 6.5 : 5.5}rem) / (${((done ? 4 : countdown(left).length) * 0.6).toFixed(1)} * var(--kiosk-clock-width, 1))))` }}
              >
                {done ? "Done" : countdown(left)}
              </p>
            </div>
            <button
              type="button"
              onClick={event => { event.stopPropagation(); onRemove(timer.id); }}
              className={`flex shrink-0 items-center justify-center rounded-full bg-muted/70 text-muted-foreground active:bg-muted ${big ? "h-14 w-14" : "h-12 w-12"}`}
              aria-label={`Cancel ${timerAriaName(timer)}`}
            >
              <X className={big ? "h-7 w-7" : "h-6 w-6"} />
            </button>
            <span className="absolute inset-x-0 bottom-0 h-1.5 bg-primary/15" aria-hidden="true">
              <span className="block h-full bg-primary transition-[width] duration-300" style={{ width: `${progress * 100}%` }} />
            </span>
          </li>
        );
      })}
      {hidden > 0 && (
        <li style={{ height: TIMER_CARD[size].height }} className={`flex items-center justify-center rounded-[1.75rem] text-lg font-semibold text-muted-foreground ${glass}`}>
          + {hidden} more
        </li>
      )}
    </ul>
  );
}

/** Running timers as one slim row above the other tabs (Home shows them big). */
export function TimerStrip({ timers, onRemove, onOpen, glass }: {
  timers: KioskTimer[]; onRemove: (id: string) => void; glass: string;
  /** Tapping a timer opens it big (TimerFocus). */
  onOpen: (id: string) => void;
}) {
  const now = useTick(timers.length > 0);
  if (timers.length === 0) return null;
  const sorted = [...timers].sort((a, b) => a.endsAt - b.endsAt);
  return (
    <ul className="mx-4 mb-2 flex h-14 gap-2 overflow-hidden" aria-label="Timers">
      {sorted.map(timer => (
        <li
          key={timer.id}
          role="button"
          tabIndex={0}
          aria-label={`${timerAriaName(timer)}: open it big`}
          onClick={() => onOpen(timer.id)}
          onKeyDown={event => { if (event.key === "Enter" || event.key === " ") onOpen(timer.id); }}
          className="@container min-w-0 max-w-xs flex-1 cursor-pointer active:opacity-80"
        >
          {/* Many timers on a narrow screen: a chip too small for the name drops it, then the X
              (the tap opens the timer big, with Cancel), rather than spilling into the next chip. */}
          <div className={`flex h-14 items-center gap-2 rounded-full pl-4 pr-1 @max-[11rem]:justify-center @max-[11rem]:px-3 ${glass}`}>
            <Timer className="h-5 w-5 shrink-0 text-primary" />
            <FitText className="min-w-0 flex-1 text-base @max-[14rem]:hidden" min={0.75}>{timerTitle(timer)}</FitText>
            <span className="kiosk-clock shrink-0 text-xl @max-[14rem]:flex-1 @max-[11rem]:flex-none">{timer.endsAt <= now ? "Done" : countdown(timer.endsAt - now)}</span>
            <button type="button" onClick={event => { event.stopPropagation(); onRemove(timer.id); }} className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full text-muted-foreground active:bg-muted @max-[11rem]:hidden" aria-label={`Cancel ${timerAriaName(timer)}`}>
              <X className="h-6 w-6" />
            </button>
          </div>
        </li>
      ))}
    </ul>
  );
}

/**
 * When a timer runs out: says so once, then a loud alarm that repeats until
 * someone taps Stop (or five minutes pass), over a full-screen overlay that
 * shows on any tab.
 */
export function TimerAlarm({ timers, onRemove, onSnooze, compact = false, alarm = TIMER_ALARM_DEFAULTS, hushed = false, voiceStop = false }: {
  timers: KioskTimer[]; onRemove: (id: string) => void;
  /**
   * Its name was said while it rang: quiet, and out of the way of Talk, until
   * that conversation ends ("stop" there ends it; anything else and it rings on).
   */
  hushed?: boolean;
  /** The wake listener is on, so saying "stop" works: the overlay says so. */
  voiceStop?: boolean;
  /** Sound, volume, how long it rings and whether it says so first (Settings → Wall screen → Timer alarm). */
  alarm?: KioskTimerAlarm;
  /** Starts a finished timer again for `ms` (adjustTimer). */
  onSnooze: (id: string, ms: number) => void;
  /** A short window: smaller type and buttons so it all fits. */
  compact?: boolean;
}) {
  const now = useTick(timers.length > 0);
  const ringing = timers.filter(timer => timer.endsAt <= now);
  const ringingKey = ringing.map(timer => timer.id).join(",");
  const announced = useRef(new Set<string>());
  const [alarmOn, setAlarmOn] = useState(false);
  const stillRinging = useRef("");
  stillRinging.current = ringingKey;

  const ringForMs = Math.min(RING_FOR_MS, alarm.ringSeconds * 1000);
  const alarmRef = useRef(alarm);
  alarmRef.current = alarm;

  // Give up on its own after the chosen time.
  useEffect(() => {
    for (const timer of ringing) if (now - timer.endsAt > ringForMs) onRemove(timer.id);
  }, [ringing, now, onRemove, ringForMs]);

  // Say which timer finished, then sound the alarm (it would drown the words
  // out). Runs only when the set of ringing timers changes, not every tick.
  useEffect(() => {
    if (!ringingKey) { setAlarmOn(false); return; }
    const fresh = timers.filter(timer => ringingKey.split(",").includes(timer.id) && !announced.current.has(timer.id));
    if (fresh.length === 0) return;
    fresh.forEach(timer => announced.current.add(timer.id));
    if (alarmOn) return; // Already sounding: the overlay shows the new one.
    if (!alarmRef.current.sayDone) { setAlarmOn(true); return; }
    // Every timer that's ringing, by name ("Pasta and eggs are done.").
    const text = doneLine(timers.filter(timer => ringingKey.split(",").includes(timer.id)));
    void Promise.race([speak(text, "timer-alarm"), new Promise(resolve => window.setTimeout(resolve, SPEECH_FIRST_MS))])
      .then(() => { if (stillRinging.current) setAlarmOn(true); });
  }, [ringingKey]);

  // The give-up time counts from when each timer ran out, hushed or not; starting again only re-sounds it.
  // It sounds until the last one to run out gives up, so a second timer ringing later is heard for its full time.
  const lastDone = ringing.reduce((last, timer) => Math.max(last, timer.endsAt), 0);
  useEffect(() => {
    if (!alarmOn || hushed) return;
    startAlarm(Math.max(1_000, lastDone + ringForMs - Date.now()), alarmRef.current);
    return () => stopAlarm();
  }, [alarmOn, hushed, lastDone]);

  if (ringing.length === 0 || hushed) return null;
  const stop = () => {
    stopSpeaking("timer-alarm");
    setAlarmOn(false);
    ringing.forEach(timer => onRemove(timer.id));
  };
  const snooze = (ms: number) => {
    const [timer] = ringing;
    stopSpeaking("timer-alarm");
    setAlarmOn(false);
    announced.current.delete(timer.id);
    onSnooze(timer.id, ms);
  };
  return (
    <div
      data-kiosk-overlay
      className={`fixed inset-0 z-50 flex flex-col items-center justify-center bg-primary px-8 text-center text-primary-foreground ${compact ? "gap-4" : "gap-8"}`}
      role="alertdialog"
      aria-label="Timer done"
    >
      <span className="absolute inset-0 bg-black/25 motion-safe:animate-pulse" aria-hidden="true" />
      <Timer className={`relative motion-safe:animate-bounce ${compact ? "h-12 w-12" : "h-20 w-20"}`} />
      <div className="relative">
        <p className={`font-semibold uppercase tracking-[0.2em] opacity-85 ${compact ? "text-base" : "text-xl"}`}>Timer done</p>
        {/* Two or three: one name each (wrapping to two lines at most), so every name shows (joined, a long first name clamped the others away). */}
        {ringing.length === 2 || ringing.length === 3 ? (
          <ul className={`mx-auto max-w-[min(90vw,64rem)] font-serif font-semibold leading-tight ${compact ? "space-y-1 text-3xl" : "space-y-2 text-5xl"}`}>
            {ringing.map(timer => <li key={timer.id} className="text-balance break-words">{timerTitle(timer)}</li>)}
          </ul>
        ) : (
          <p className={`mx-auto max-w-[min(90vw,64rem)] break-words font-serif font-semibold leading-tight ${compact ? "text-4xl" : "text-6xl"}`}>
            {ringingTitle(ringing)}
          </p>
        )}
        <p className={`font-medium opacity-80 ${compact ? "mt-1 text-lg" : "mt-3 text-2xl"}`}>{ringing.map(timer => minutesLabel(timer.durationMs)).join(" · ")}</p>
        {voiceStop && !kioskAudioLocked() && (
          <p className={`font-medium opacity-80 ${compact ? "mt-1 text-base" : "mt-2 text-xl"}`}>Or just say “stop”</p>
        )}
        {kioskAudioLocked() && (
          <p className={`mt-3 flex items-center justify-center gap-2 font-medium ${compact ? "text-base" : "text-lg"}`}><Volume2 className="h-5 w-5" /> Tap the screen to hear the alarm</p>
        )}
      </div>
      <div className="relative flex flex-wrap items-center justify-center gap-4">
        {/* primary-foreground, not white: in dark the pastel primary would be text on white. */}
        <button
          type="button"
          onClick={stop}
          className={`flex items-center gap-4 rounded-full bg-primary-foreground font-semibold text-primary shadow-2xl active:scale-95 ${compact ? "min-h-16 px-12 text-3xl" : "min-h-24 px-16 text-4xl"}`}
        >
          <BellOff className={compact ? "h-8 w-8" : "h-10 w-10"} /> Stop
        </button>
        {/* The two snoozes wrap together, so a narrow screen shows Stop above both rather than one left over. */}
        {ringing.length === 1 && (
          <div className="flex gap-4">
            {[1, 5].map(minutes => (
              <button
                key={minutes}
                type="button"
                onClick={() => snooze(minutes * 60_000)}
                className={`flex items-center gap-2 rounded-full border-4 border-primary-foreground/70 font-semibold active:bg-primary-foreground/15 ${compact ? "min-h-16 px-6 text-2xl" : "min-h-20 px-8 text-3xl"}`}
              >
                <Plus className={compact ? "h-6 w-6" : "h-7 w-7"} /> {minutes} min
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}


/**
 * One timer, big enough to read across the kitchen, with large buttons to
 * add or take off time and to cancel it (tapped from Home's timer cards or
 * the timer strip). It reads the same timers voice sees, so a change by voice
 * shows here and a change here is what voice hears next. When the timer runs
 * out, TimerAlarm takes over the screen; when it's gone (cancelled, stopped),
 * Kiosk closes this. Nothing scrolls: the countdown takes whatever height the
 * header and buttons leave.
 */
/**
 * How wide `text` is, in ems of the countdown's serif: its widest digit is
 * just over 0.6em, a colon 0.2em ("Done" 2.2em). Sizing by this, rather than
 * by character count, lets "1:05:00" fill the width without overflowing.
 */
function countdownEms(text: string): number {
  if (!/^[\d:]+$/.test(text)) return 2.2;
  return [...text].reduce((sum, char) => sum + (char === ":" ? 0.2 : 0.62), 0);
}

export function TimerFocus({ timers, id, onSelect, onAdjust, onRemove, onClose, compact = false }: {
  timers: KioskTimer[];
  id: string;
  /** Show another running timer instead. */
  onSelect: (id: string) => void;
  onAdjust: (id: string, deltaMs: number) => void;
  onRemove: (id: string) => void;
  onClose: () => void;
  /** A short window: smaller buttons, so the countdown keeps its room. */
  compact?: boolean;
}) {
  const now = useTick(true);
  const timer = timers.find(item => item.id === id);
  if (!timer) return null;
  const left = timer.endsAt - now;
  const done = left <= 0;
  const text = done ? "Done" : countdown(left);
  const progress = Math.min(1, Math.max(0, 1 - left / timer.durationMs));
  const sorted = [...timers].sort((a, b) => a.endsAt - b.endsAt);
  const button = `flex min-w-0 items-center justify-center gap-2 rounded-[1.75rem] font-semibold active:scale-[0.97] disabled:opacity-35 ${compact ? "min-h-16 text-2xl" : "min-h-24 text-3xl"}`;
  return (
    <div className={`fixed inset-0 z-40 flex flex-col bg-background/95 text-foreground backdrop-blur-xl ${compact ? "gap-3 p-4" : "gap-5 p-6"}`} role="dialog" aria-modal="true" aria-label={timerAriaName(timer)}>
      <header className="flex shrink-0 items-center gap-3">
        <Timer className="h-8 w-8 shrink-0 text-primary" aria-hidden="true" />
        <FitText className={`min-w-0 flex-1 font-semibold ${compact ? "text-2xl" : "text-3xl"}`} min={0.7}>{timerTitle(timer)}</FitText>
        <button type="button" onClick={onClose} className={`flex shrink-0 items-center gap-2 rounded-full bg-muted/80 px-6 font-semibold active:bg-muted ${compact ? "min-h-14 text-xl" : "min-h-16 text-2xl"}`}>
          <X className="h-7 w-7" /> Close
        </button>
      </header>
      {/* Other running timers, to switch between them; one row, the rest cut off. */}
      {sorted.length > 1 && (
        <ul className="flex h-14 shrink-0 gap-2 overflow-hidden" aria-label="Other timers">
          {sorted.map(item => (
            <li key={item.id} className="@container min-w-0 max-w-xs flex-1">
              <button
                type="button"
                onClick={() => onSelect(item.id)}
                aria-current={item.id === id}
                className={`flex h-14 w-full items-center justify-center gap-2 rounded-full px-4 text-lg @max-[8rem]:px-2 ${item.id === id ? "bg-primary text-primary-foreground" : "bg-muted/70 active:bg-muted"}`}
              >
                {/* A chip too narrow for a readable name (six timers on a portrait screen) shows just the time. */}
                <FitText className="min-w-0 flex-1 text-left @max-[8rem]:hidden" min={0.75}>{timerTitle(item)}</FitText>
                <span className="kiosk-clock shrink-0 text-xl @max-[8rem]:text-lg">{item.endsAt <= now ? "Done" : countdown(item.endsAt - now)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 overflow-hidden" style={{ containerType: "size" }}>
        {/* As big as the space allows: the height left, or the width for "1:05:00". */}
        <p
          className={`kiosk-clock whitespace-nowrap leading-none ${done ? "text-primary" : ""}`}
          style={{ fontSize: `min(80cqh, calc(94cqw / (${countdownEms(text).toFixed(2)} * var(--kiosk-clock-width, 1))))` }}
          role="timer"
          aria-live="off"
        >
          {text}
        </p>
        <span className="block h-3 w-full max-w-4xl shrink-0 overflow-hidden rounded-full bg-primary/15" aria-hidden="true">
          <span className="block h-full bg-primary transition-[width] duration-300" style={{ width: `${progress * 100}%` }} />
        </span>
      </div>
      {/* Two by two on a narrow (portrait) screen, where four across leaves "Cancel" no room. */}
      <div className="grid shrink-0 grid-cols-2 gap-3 sm:grid-cols-4">
        <button type="button" onClick={() => onAdjust(timer.id, -60_000)} disabled={!canTakeOff(left, -60_000)} className={`${button} border-4 border-foreground/20 bg-muted/80 active:bg-muted`} aria-label="Take off 1 minute">
          <Minus className="h-8 w-8 shrink-0" /> 1 min
        </button>
        <button type="button" onClick={() => onAdjust(timer.id, 60_000)} className={`${button} bg-primary text-primary-foreground`} aria-label="Add 1 minute">
          <Plus className="h-8 w-8 shrink-0" /> 1 min
        </button>
        <button type="button" onClick={() => onAdjust(timer.id, 5 * 60_000)} className={`${button} bg-primary text-primary-foreground`} aria-label="Add 5 minutes">
          <Plus className="h-8 w-8 shrink-0" /> 5 min
        </button>
        <button type="button" onClick={() => onRemove(timer.id)} className={`${button} border-4 border-destructive/60 text-destructive`} aria-label={`Cancel ${timerAriaName(timer)}`}>
          <Trash2 className="h-8 w-8 shrink-0" /> Cancel
        </button>
      </div>
    </div>
  );
}
