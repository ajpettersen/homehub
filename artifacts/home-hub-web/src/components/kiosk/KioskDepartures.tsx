import { FitPillText, FitText, usePillWidths } from "./KioskFitText";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { Bus, CalendarClock, X } from "lucide-react";
import { announce } from "@/lib/kioskAudio";
import { personStyle } from "@/lib/personColors";
import { DEPARTURE_REOPEN_EVENT } from "@/lib/kioskNowDepartures";
import { KIOSK_TEXT } from "./kioskSizes";
import {
  activeDeparture, announcementDue, announcementText, clockText, countdownClock, departureText,
  type ActiveDeparture, type KioskCountdown, type KioskDeparture,
} from "./departureTimes";

export type { KioskCountdown, KioskDeparture, LeaveByEvent } from "./departureTimes";

// "Bus in 10 minutes" on the wall screen. Read-only: departures come from
// Settings → Wall screen → Leaving & countdowns, through /api/kiosk/summary,
// and the screen counts down from its own clock.
//
// When a departure's window opens the screen chimes and says it once (if the
// parent left announcing on), then flips to a full-screen countdown. A tap
// anywhere closes it for that departure; until the window ends a pill stays
// at the top of every tab (on Home, the "now" strip's line), and tapping it
// brings the countdown back. It closes itself a few minutes after.
//
// Layering: z-[45], above the tabs and ordinary sheets (z-40), below a ringing
// timer and the PIN pad (z-50) and the camera view (z-[400]), so it never
// hides those.

/** Amber for the last five minutes, readable in light and dark. */
const AMBER = "border-amber-400/70 bg-amber-100/80 text-amber-950 dark:bg-amber-500/25 dark:text-amber-50";

// ── What's been dismissed and said today (localStorage, so a reload doesn't repeat it) ──

const DISMISSED_KEY = "homehub.kiosk.departureDismissed";
const SAID_KEY = "homehub.kiosk.departureSaid";

function readDay(storageKey: string, today: string): Set<string> {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey) ?? "{}") as { day?: string; keys?: string[] };
    return new Set(saved.day === today && Array.isArray(saved.keys) ? saved.keys : []);
  } catch {
    return new Set();
  }
}

function writeDay(storageKey: string, today: string, keys: Set<string>): void {
  try { localStorage.setItem(storageKey, JSON.stringify({ day: today, keys: [...keys] })); } catch { /* memory only */ }
}

// Dismissed departures as a tiny store, so the overlay and the pill agree.
let dismissedVersion = 0;
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function setDismissed(today: string, key: string, dismissed: boolean): void {
  const keys = readDay(DISMISSED_KEY, today);
  if (dismissed) keys.add(key); else keys.delete(key);
  writeDay(DISMISSED_KEY, today, keys);
  dismissedVersion += 1;
  for (const listener of listeners) listener();
}
function useDismissed(today: string, key: string | null): boolean {
  useSyncExternalStore(subscribe, () => dismissedVersion);
  return key ? readDay(DISMISSED_KEY, today).has(key) : false;
}

/** The screen's clock, every second while `on` (only the countdown re-renders, not the whole screen). */
function useSecondTick(on: boolean): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    if (!on) return;
    setNow(new Date());
    const timer = window.setInterval(() => setNow(new Date()), 1000);
    return () => window.clearInterval(timer);
  }, [on]);
  return now;
}

/**
 * The full-screen countdown, plus its announcements. Mount once at the wall
 * screen's root. `now` is the screen's slower clock: it wakes this up near a
 * window, then it ticks every second on its own.
 */
/**
 * `covered`: something on screen already counts down to the same departure (the School morning view),
 * so the chime and the spoken line still happen but the full-screen countdown stays hidden.
 */
export function DepartureTakeover({ departures, today, now, compact = false, covered = false }: {
  departures: KioskDeparture[]; today: string; now: Date; compact?: boolean; covered?: boolean;
}) {
  // Wake a minute before a window opens, so the opening line isn't missed between slow ticks.
  const near = departures.some(departure => !!activeDeparture([{ ...departure, windowMinutes: departure.windowMinutes + 1 }], now));
  const tick = useSecondTick(near);
  const clock = near && tick > now ? tick : now;
  const active = activeDeparture(departures, clock);
  const dismissed = useDismissed(today, active?.key ?? null);

  // Chime and say it once when the window opens, and at 5 minutes.
  const stage = announcementDue(active);
  const saidKey = stage && active ? `${active.key}|${stage}` : null;
  useEffect(() => {
    if (!saidKey || !active || !stage) return;
    const said = readDay(SAID_KEY, today);
    if (said.has(saidKey)) return;
    said.add(saidKey);
    writeDay(SAID_KEY, today, said);
    // While the browser holds sound back, announce() stays quiet; the countdown still shows.
    void announce(announcementText(stage, active.departure));
  }, [saidKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // The strip's line asks for it back.
  useEffect(() => {
    const reopen = (event: Event) => {
      const key = (event as CustomEvent<string>).detail;
      if (typeof key === "string") setDismissed(today, key, false);
    };
    window.addEventListener(DEPARTURE_REOPEN_EVENT, reopen);
    return () => window.removeEventListener(DEPARTURE_REOPEN_EVENT, reopen);
  }, [today]);

  if (!active || dismissed || covered) return null;
  return <TakeoverView active={active} compact={compact} onClose={() => setDismissed(today, active.key, true)} />;
}

function TakeoverView({ active, compact, onClose: close }: { active: ActiveDeparture; compact: boolean; onClose: () => void }) {
  const urgent = active.state !== "later";
  const people = active.departure.people ?? [];
  // It can open over a sheet someone is typing in (a Grocery ask). Take the
  // focus off that field so the tablet's keyboard drops and keys don't land in a
  // hidden box, and hand it back when the countdown closes, text untouched.
  const typingIn = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const focused = document.activeElement;
    if (focused instanceof HTMLElement && focused !== document.body) {
      typingIn.current = focused;
      focused.blur();
    }
  }, []);
  const onClose = () => {
    close();
    const field = typingIn.current;
    if (field?.isConnected) field.focus({ preventScroll: true });
  };
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`${active.departure.name} countdown. Tap to close.`}
      onClick={onClose}
      data-kiosk-overlay
      className={`fixed inset-0 z-[45] flex cursor-pointer flex-col items-center justify-center overflow-hidden px-8 text-center backdrop-blur-2xl ${
        urgent ? "bg-amber-100/95 text-amber-950 dark:bg-amber-950/95 dark:text-amber-50" : "bg-background/92 text-foreground"} ${compact ? "gap-2" : "gap-5"}`}
    >
      <button
        type="button"
        onClick={event => { event.stopPropagation(); onClose(); }}
        className="absolute right-5 top-5 flex h-14 items-center gap-2 rounded-full bg-foreground/10 px-6 text-xl active:bg-foreground/20"
      >
        <X className="h-6 w-6" aria-hidden="true" /> Close
      </button>
      {/* A long name wraps (the icon flows with the first line), never one cut-off line. */}
      <p className={`max-w-full break-words leading-tight ${compact ? "text-3xl" : "text-5xl"} font-medium`}>
        <Bus className={`mr-4 inline-block h-[1.1em] w-[1.1em] align-[-0.2em] ${urgent ? "" : "text-primary"}`} aria-hidden="true" />
        {active.departure.name}
      </p>
      {/* Huge, but always inside the screen: sized from both the width and the height. */}
      <p className="kiosk-clock leading-none" style={{ fontSize: "min(calc(30vw / var(--kiosk-clock-width, 1)), 36vh)" }}>
        {active.state === "now" ? "Now!" : countdownClock(active.msLeft)}
      </p>
      <p className={`${compact ? "text-xl" : "text-3xl"} ${urgent ? "" : "text-muted-foreground"}`}>
        {active.state === "now" ? `Time to go: ${clockText(active.departure.time)}` : `Leaves at ${clockText(active.departure.time)}`}
      </p>
      {people.length > 0 && (
        <ul className="flex max-w-full flex-wrap justify-center gap-3 overflow-hidden" style={{ maxHeight: compact ? 44 * 2 + 12 : 56 * 2 + 12 }} aria-label="For">
          {people.map(person => (
            <li key={person.name} style={personStyle(person.color)} className={`flex max-w-full shrink-0 items-center rounded-full px-5 ${compact ? "min-h-11 text-xl" : "min-h-14 text-2xl"}`}>
              <span className="break-words">{person.name}</span>
            </li>
          ))}
        </ul>
      )}
      <p className={`absolute inset-x-0 bottom-5 text-lg ${urgent ? "" : "text-muted-foreground"}`}>Tap anywhere to use the screen</p>
    </div>
  );
}

/**
 * The small countdown at the top of tabs other than Home (Home has the
 * strip's line), while a dismissed departure's window is still open. Tap to
 * bring the full screen back.
 */
/** Whether Home's departure pill shows (a departure is on and its countdown was closed). */
export function useDeparturePillShowing(departures: KioskDeparture[], today: string, now: Date): boolean {
  const active = activeDeparture(departures, now);
  const dismissed = useDismissed(today, active?.key ?? null);
  return !!active && dismissed;
}

export function DeparturePill({ departures, today, now, glass, inline = false, compact = false }: {
  departures: KioskDeparture[]; today: string; now: Date; glass: string;
  /** Home: just the pill, among the clock's other pills (no row of its own). */
  inline?: boolean;
  /** Home in a short window: the bar can't grow, and the pill may share a row with another. */
  compact?: boolean;
}) {
  const active = activeDeparture(departures, now);
  const dismissed = useDismissed(today, active?.key ?? null);
  const countdown = !active ? "" : active.state === "now" ? "now!" : `${active.minutesLeft} min`;
  const widths = usePillWidths(active?.departure.name ?? "", countdown);
  if (!active || !dismissed) return null;
  const urgent = active.state !== "later";
  if (inline) {
    return (
      <button
        type="button"
        onClick={() => setDismissed(today, active.key, false)}
        style={compact ? widths : undefined}
        className={`flex min-h-12 max-w-[min(16rem,100%)] min-w-0 shrink-0 items-center gap-2 rounded-full px-4 text-left text-lg font-medium [text-shadow:none] active:opacity-80 ${urgent ? "bg-amber-100/95 text-amber-900 dark:bg-amber-500/30 dark:text-amber-50" : `${glass} text-foreground`}`}
        aria-label={`${departureText(active)}: show the countdown`}
      >
        <Bus className={`h-5 w-5 shrink-0 ${urgent ? "" : "text-primary"}`} aria-hidden="true" />
        {/* A long name gets smaller, then wraps, and the pill grows with it (a little smaller again rather than
            breaking a word: "Westminster" in Nunito at 1024 px wide). Not in a short window's bar, which can't
            grow: there it's fitted to the pill like the clock's other pills (a long name made the pill taller
            than the bar, cutting "8 min" off, and a squeezed one broke "School" in two). */}
        {compact ? <FitPillText text={active.departure.name} tall /> : <FitText min={0.8} wordMin={0.65}>{active.departure.name}</FitText>}
        <span className="shrink-0 tabular-nums">{countdown}</span>
      </button>
    );
  }
  return (
    <div className="mx-4 mb-2 flex min-h-12 justify-center">
      <button
        type="button"
        onClick={() => setDismissed(today, active.key, false)}
        className={`flex min-h-12 min-w-0 max-w-xl items-center gap-2 rounded-full px-5 text-left active:opacity-80 ${glass} ${urgent ? AMBER : ""}`}
        aria-label={`${departureText(active)}: show the countdown`}
      >
        <Bus className={`h-5 w-5 shrink-0 ${urgent ? "" : "text-primary"}`} aria-hidden="true" />
        {/* A long name gets smaller (then wraps); how long is left never does. */}
        <FitText className="text-lg font-medium" min={0.8}>{active.departure.name}</FitText>
        <span className="shrink-0 text-lg font-medium tabular-nums">{active.state === "now" ? "now!" : `in ${active.minutesLeft} min`}</span>
        <span className={`shrink-0 tabular-nums ${urgent ? "" : "text-muted-foreground"}`}>{clockText(active.departure.time)}</span>
      </button>
    </div>
  );
}

function shortDays(days: number): string {
  return days === 0 ? "today" : days === 1 ? "tomorrow" : `${days}d`;
}

/** The Calendar tab's strip: every countdown that fits on one line, nearest first. */
export function CountdownStrip({ countdowns, glass }: { countdowns: KioskCountdown[]; glass: string }) {
  if (countdowns.length === 0) return null;
  return (
    <div className={`${glass} flex h-12 shrink-0 items-center gap-2 overflow-hidden px-4`} aria-label="Countdowns">
      <CalendarClock className="h-5 w-5 shrink-0 text-primary" aria-hidden="true" />
      {/* Chips that don't fit are left off whole (flex-wrap + a fixed height), never half-shown; each name is whole. */}
      <ul className="flex h-9 min-w-0 flex-1 flex-wrap items-center gap-2 overflow-hidden">
        {countdowns.map(item => (
          <li key={item.id} className={`flex h-9 shrink-0 items-center gap-1.5 rounded-full bg-background/60 px-3 ${KIOSK_TEXT.meta}`}>
            {item.emoji && <span aria-hidden="true">{item.emoji}</span>}
            <span className="whitespace-nowrap font-normal">{item.name}</span>
            <span className="tabular-nums text-muted-foreground">{shortDays(item.daysLeft)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
