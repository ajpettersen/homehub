import { useCallback, useEffect, useRef, useState } from "react";
import { BellOff, Minus, Plus, Timer, X } from "lucide-react";
import { announce, playChime } from "@/lib/kioskAudio";

// Timers live only on this screen (in localStorage, so a reload keeps them).
// Nothing about them goes to the server.

export interface KioskTimer {
  id: string;
  label: string;
  durationMs: number;
  endsAt: number;
}

const STORAGE_KEY = "kiosk-timers";
export const MAX_TIMERS = 6;
/** A finished timer rings this long before giving up on its own. */
const RING_FOR_MS = 2 * 60_000;
const RING_EVERY_MS = 4_000;
const PRESET_MINUTES = [1, 2, 3, 5, 10, 15, 20, 30, 45, 60];
const LABELS = ["Timer", "Screen time", "Cooking", "Bath", "Homework", "Quiet time"];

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
    setTimers(current => [...current, { id: crypto.randomUUID(), label, durationMs, endsAt: Date.now() + durationMs }].slice(-MAX_TIMERS));
  }, []);
  const remove = useCallback((id: string) => setTimers(current => current.filter(timer => timer.id !== id)), []);
  const addMinute = useCallback((id: string) => setTimers(current => current.map(timer => timer.id === id
    ? { ...timer, endsAt: Math.max(timer.endsAt, Date.now()) + 60_000, durationMs: timer.durationMs + 60_000 }
    : timer)), []);
  return { timers, start, remove, addMinute };
}

function useTick(active: boolean): number {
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

/**
 * Running timers as a strip above the current tab, and a full-screen alert
 * that chimes until someone taps Stop when one runs out.
 */
export function TimerLayer({ timers, onRemove, onAddMinute }: {
  timers: KioskTimer[]; onRemove: (id: string) => void; onAddMinute: (id: string) => void;
}) {
  const now = useTick(timers.length > 0);
  const ringing = timers.filter(timer => timer.endsAt <= now);
  const running = timers.filter(timer => timer.endsAt > now).sort((a, b) => a.endsAt - b.endsAt);
  const spoken = useRef(new Set<string>());
  const lastChime = useRef(0);

  useEffect(() => {
    if (ringing.length === 0) return;
    for (const timer of ringing) {
      if (now - timer.endsAt > RING_FOR_MS) { onRemove(timer.id); continue; }
      if (!spoken.current.has(timer.id)) {
        spoken.current.add(timer.id);
        lastChime.current = now;
        void announce(`${timer.label === "Timer" ? "Your" : `The ${timer.label.toLowerCase()}`} timer is done.`, "timer");
        return;
      }
    }
    if (now - lastChime.current >= RING_EVERY_MS) {
      lastChime.current = now;
      void playChime("timer");
    }
  }, [ringing, now, onRemove]);

  return (
    <>
      {running.length > 0 && (
        <ul className="mx-6 mb-3 flex flex-wrap gap-3" aria-label="Timers">
          {running.map(timer => {
            const left = timer.endsAt - now;
            const progress = 1 - left / timer.durationMs;
            return (
              <li key={timer.id} className="relative flex min-w-0 flex-1 basis-64 items-center gap-3 overflow-hidden rounded-[1.5rem] border border-border/70 bg-card py-3 pl-5 pr-3 shadow-lg shadow-black/5">
                <span className="absolute inset-y-0 left-0 -z-0 bg-primary/10 transition-[width] duration-300" style={{ width: `${Math.min(100, progress * 100)}%` }} />
                <Timer className="relative h-7 w-7 shrink-0 text-primary" />
                <div className="relative min-w-0 flex-1">
                  <p className="truncate text-base font-bold uppercase tracking-[0.12em] text-muted-foreground">{timer.label}</p>
                  <p className="font-serif text-4xl font-semibold leading-none tabular-nums">{countdown(left)}</p>
                </div>
                <button type="button" onClick={() => onAddMinute(timer.id)} className="relative flex h-14 items-center gap-1 rounded-full border-2 border-border px-4 text-lg font-bold active:bg-muted" aria-label={`Add a minute to ${timer.label}`}>
                  <Plus className="h-5 w-5" />1
                </button>
                <button type="button" onClick={() => onRemove(timer.id)} className="relative flex h-14 w-14 items-center justify-center rounded-full text-muted-foreground active:bg-muted" aria-label={`Cancel ${timer.label} timer`}>
                  <X className="h-7 w-7" />
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {ringing.length > 0 && (
        <div className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-8 bg-primary/95 px-10 text-center text-primary-foreground backdrop-blur" role="alertdialog" aria-label="Timer done">
          <Timer className="h-24 w-24 motion-safe:animate-bounce" />
          <div>
            <p className="font-serif text-7xl font-bold">{ringing.length === 1 ? `${ringing[0].label} is done` : `${ringing.length} timers are done`}</p>
            <p className="mt-4 text-3xl font-semibold opacity-80">{ringing.map(timer => minutesLabel(timer.durationMs)).join(" · ")}</p>
          </div>
          <div className="flex gap-4">
            <button
              type="button"
              onClick={() => ringing.forEach(timer => onRemove(timer.id))}
              className="flex min-h-24 items-center gap-3 rounded-full bg-white px-12 text-4xl font-bold text-primary shadow-2xl"
            >
              <BellOff className="h-10 w-10" /> Stop
            </button>
            {ringing.length === 1 && (
              <button
                type="button"
                onClick={() => { spoken.current.delete(ringing[0].id); onAddMinute(ringing[0].id); }}
                className="flex min-h-24 items-center gap-3 rounded-full border-4 border-white/70 px-10 text-3xl font-bold"
              >
                <Plus className="h-8 w-8" /> 1 more minute
              </button>
            )}
          </div>
        </div>
      )}
    </>
  );
}

/** The sheet for starting a timer: pick a name, tap a length. */
export function TimerSheet({ onStart, onClose, full, compact = false }: {
  onStart: (minutes: number, label: string) => void; onClose: () => void; full: boolean;
  /** A short window: slimmer buttons, and the lengths in one row where it's wide enough, so the sheet fits. */
  compact?: boolean;
}) {
  const [label, setLabel] = useState(LABELS[0]);
  const [custom, setCustom] = useState(25);
  const startAndClose = (minutes: number) => { onStart(minutes, label); onClose(); };
  const round = compact ? "h-12 w-12" : "h-16 w-16";

  return (
    <div className="fixed inset-0 z-40 flex items-end bg-black/40" onClick={onClose}>
      <div className={`w-full rounded-t-[2.25rem] bg-card shadow-2xl ${compact ? "p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))]" : "p-8 pb-[max(2rem,env(safe-area-inset-bottom))]"}`} onClick={event => event.stopPropagation()} role="dialog" aria-label="Start a timer">
        <div className={`flex items-center justify-between ${compact ? "mb-3" : "mb-6"}`}>
          <h2 className={`flex items-center gap-3 font-serif font-bold ${compact ? "text-3xl" : "text-4xl"}`}><Timer className={compact ? "h-8 w-8 text-primary" : "h-9 w-9 text-primary"} /> Start a timer</h2>
          <button type="button" onClick={onClose} className={`flex ${round} items-center justify-center rounded-full active:bg-muted`} aria-label="Close"><X className="h-8 w-8" /></button>
        </div>
        {full ? (
          <p className="py-6 text-2xl text-muted-foreground">That's the most timers this screen can run at once. Cancel one first.</p>
        ) : (
          <>
            <div className={`flex flex-wrap gap-2 ${compact ? "mb-3" : "mb-6"}`}>
              {LABELS.map(option => (
                <button key={option} type="button" onClick={() => setLabel(option)}
                  className={`rounded-full px-5 font-semibold ${compact ? "min-h-12 text-lg" : "min-h-14 text-xl"} ${label === option ? "bg-primary text-primary-foreground" : "bg-muted text-foreground"}`}>
                  {option}
                </button>
              ))}
            </div>
            <div className={`grid grid-cols-5 ${compact ? "gap-2 min-[900px]:grid-cols-10" : "gap-3"}`}>
              {PRESET_MINUTES.map(minutes => (
                <button key={minutes} type="button" onClick={() => startAndClose(minutes)}
                  className={`flex flex-col items-center justify-center rounded-3xl border-2 border-border bg-background active:border-primary active:bg-primary/10 ${compact ? "min-h-16" : "min-h-24"}`}>
                  <span className={`font-serif font-bold tabular-nums ${compact ? "text-3xl leading-none" : "text-4xl"}`}>{minutes >= 60 ? minutes / 60 : minutes}</span>
                  <span className="text-base font-semibold text-muted-foreground">{minutes >= 60 ? "hour" : "min"}</span>
                </button>
              ))}
            </div>
            <div className={`flex items-center gap-4 rounded-3xl bg-muted/60 ${compact ? "mt-3 p-2" : "mt-6 p-4"}`}>
              <button type="button" onClick={() => setCustom(value => Math.max(1, value - 5))} className={`flex ${round} items-center justify-center rounded-full bg-background shadow-sm`} aria-label="Five minutes less"><Minus className="h-7 w-7" /></button>
              <p className={`flex-1 text-center font-serif font-bold tabular-nums ${compact ? "text-3xl" : "text-4xl"}`}>{custom} min</p>
              <button type="button" onClick={() => setCustom(value => Math.min(180, value + 5))} className={`flex ${round} items-center justify-center rounded-full bg-background shadow-sm`} aria-label="Five minutes more"><Plus className="h-7 w-7" /></button>
              <button type="button" onClick={() => startAndClose(custom)} className={`rounded-full bg-primary px-8 text-2xl font-bold text-primary-foreground ${compact ? "min-h-12" : "min-h-16"}`}>Start</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
