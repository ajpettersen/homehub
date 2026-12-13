import { useEffect, useMemo, useSyncExternalStore } from "react";
import { AlertTriangle, Bus, Car, CloudRain, ListChecks, Thermometer, WifiOff, X, type LucideIcon } from "lucide-react";
import { announce, playChime } from "@/lib/kioskAudio";
import { POPUP_SHOW_MS, isQuietHour, type HomePill, type PopupItem, type PopupTone } from "@/lib/kioskPopups";
import { KioskRadarButton } from "./KioskRadar";

// ── Pop-ups: thermostat alerts, a routine starting, "leave by", rain on the way ──
//
// Pinned at the top of every tab, like reminders. Each one chimes (and says
// its line) once, can be closed, and closes itself after POPUP_SHOW_MS. What
// was said and closed is kept in localStorage, so a reload doesn't repeat it;
// nothing chimes from 10 pm to 6 am. The lines come from lib/kioskPopups.ts.

const STORE_KEY = "homehub.kiosk.popups";
/** A key not seen for this long is forgotten (an alert that cleared can pop up again later). A reload takes seconds. */
const FORGET_AFTER_MS = 10 * 60_000;

interface PopupMemory { seen: number; last: number; said: boolean; closed: boolean }
type Memory = Record<string, PopupMemory>;

let memory: Memory = read();
const listeners = new Set<() => void>();

function read(): Memory {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE_KEY) ?? "{}") as unknown;
    return saved && typeof saved === "object" && !Array.isArray(saved) ? saved as Memory : {};
  } catch {
    return {};
  }
}

function write(next: Memory): void {
  memory = next;
  try { localStorage.setItem(STORE_KEY, JSON.stringify(next)); } catch { /* memory only */ }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function closePopup(key: string): void {
  const entry = memory[key];
  if (entry && !entry.closed) write({ ...memory, [key]: { ...entry, closed: true } });
}

/** Keeps the memory in step with what's active now and returns the pop-ups to show. */
function sync(items: PopupItem[], now: number): void {
  const active = new Set(items.map(item => item.key));
  let changed = false;
  const next: Memory = {};
  for (const [key, entry] of Object.entries(memory)) {
    if (active.has(key)) continue;
    if (now - entry.last > FORGET_AFTER_MS) { changed = true; continue; }
    next[key] = entry;
  }
  for (const item of items) {
    const entry = memory[item.key];
    const fresh: PopupMemory = entry
      ? { ...entry, last: now, closed: entry.closed || now - entry.seen > POPUP_SHOW_MS }
      : { seen: now, last: now, said: false, closed: false };
    // Only write when something that matters changed (not every tick's `last`, unless it's getting old).
    if (!entry || entry.closed !== fresh.closed || now - entry.last > 60_000) changed = true;
    next[item.key] = fresh;
  }
  if (changed) write(next);
}

/** The pop-ups still up (not closed), in the order given. Re-renders when one is closed. */
export function useOpenPopups(items: PopupItem[], now: Date): PopupItem[] {
  const snapshot = useSyncExternalStore(subscribe, () => memory);
  const time = now.getTime();
  const signature = items.map(item => item.key).join("|");
  useEffect(() => { sync(items, time); }, [signature, time]); // eslint-disable-line react-hooks/exhaustive-deps
  return useMemo(() => items.filter(item => {
    const entry = snapshot[item.key];
    return !entry ? true : !entry.closed && time - entry.seen <= POPUP_SHOW_MS;
  }), [items, snapshot, time]);
}

/** Whether the pop-up with this key is showing (Home's pill waits while it is). */
/** Which of these keys' pop-ups are still up (Home hides a pill while its pop-up shows). */
export function usePopupsShowing(keys: Array<string | undefined>, now: Date): boolean[] {
  const snapshot = useSyncExternalStore(subscribe, () => memory);
  return keys.map(key => {
    const entry = key ? snapshot[key] : undefined;
    return !!entry && !entry.closed && now.getTime() - entry.seen <= POPUP_SHOW_MS;
  });
}

export function usePopupShowing(key: string | undefined, now: Date): boolean {
  const snapshot = useSyncExternalStore(subscribe, () => memory);
  if (!key) return false;
  const entry = snapshot[key];
  return !!entry && !entry.closed && now.getTime() - entry.seen <= POPUP_SHOW_MS;
}

const TONE: Record<PopupTone, string> = {
  red: "bg-red-600 text-white",
  amber: "bg-amber-500/20 text-amber-700 dark:text-amber-300",
  sky: "bg-sky-500/15 text-sky-700 dark:text-sky-300",
  primary: "bg-primary/12 text-primary",
};

function iconFor(item: PopupItem): LucideIcon {
  if (item.kind === "thermostat") return item.key === "thermostat:sign-in" || item.title.includes("isn't reporting") ? WifiOff : AlertTriangle;
  if (item.kind === "routine") return ListChecks;
  if (item.kind === "leave") return Car;
  return CloudRain;
}

/**
 * The pop-ups, pinned above the tab. `onOpen` is what tapping one does
 * (open the thermostats or the routines); closing never needs a tap through.
 */
export function KioskPopups({ items, now, short = false, glass, onOpen }: {
  items: PopupItem[]; now: Date; short?: boolean; glass: string;
  onOpen: (item: PopupItem) => void;
}) {
  const open = useOpenPopups(items, now);

  // Chime and say each one once, together, outside quiet hours.
  const unsaid = open.filter(item => !memory[item.key]?.said).map(item => item.key).join("|");
  useEffect(() => {
    if (!unsaid || isQuietHour(new Date())) return;
    const toSay = open.filter(item => memory[item.key] && !memory[item.key].said);
    if (toSay.length === 0) return;
    const next = { ...memory };
    for (const item of toSay) next[item.key] = { ...next[item.key], said: true };
    write(next);
    // One chime, then each line (a sign-in notice has none: just the chime).
    const lines = toSay.map(item => item.speak).filter(Boolean).join(" ");
    void (lines ? announce(lines) : playChime("reminder"));
  }, [unsaid]); // eslint-disable-line react-hooks/exhaustive-deps

  if (open.length === 0) return null;
  // At most two at once; the rest wait their turn (each closes itself in a few minutes).
  return (
    <ul className={`mx-6 mb-3 grid ${short ? "gap-2" : "gap-3"}`} aria-live="polite" aria-label="Heads up">
      {open.slice(0, 2).map(item => {
        const Icon = iconFor(item);
        return (
          <li key={item.key} className={`flex h-16 min-w-0 items-center gap-4 rounded-[1.5rem] pl-3 pr-2 motion-safe:animate-in motion-safe:slide-in-from-top-4 ${glass}`}>
            <button type="button" onClick={() => { closePopup(item.key); onOpen(item); }} className="flex min-w-0 flex-1 items-center gap-4 text-left" disabled={item.kind === "rain" || item.kind === "leave"}>
              <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full ${TONE[item.tone]}`}><Icon className="h-6 w-6" aria-hidden /></span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-xl font-semibold leading-tight">{item.title}</span>
                {item.detail && <span className="block truncate text-base text-muted-foreground">{item.detail}</span>}
              </span>
            </button>
            {item.kind === "rain" && <KioskRadarButton show />}
            <button type="button" onClick={() => closePopup(item.key)} aria-label={`Close: ${item.title}`} className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full text-muted-foreground active:bg-muted">
              <X className="h-6 w-6" aria-hidden />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

const PILL_ICON: Record<HomePill["kind"] | "departure", LucideIcon> = { thermostat: Thermometer, routine: ListChecks, leave: Car, departure: Bus };

/** A small pill on Home's clock: something still going on after its pop-up closed. */
export function HomePillButton({ pill, now, glass, onTap }: { pill: HomePill; now: Date; glass: string; onTap: () => void }) {
  const waiting = usePopupShowing(pill.popupKey, now);
  if (waiting) return null;
  const Icon = PILL_ICON[pill.kind];
  const tone = pill.tone === "red" ? "bg-red-600 text-white border-transparent" : pill.tone === "amber" ? "bg-amber-100/95 text-amber-900 dark:bg-amber-500/30 dark:text-amber-50" : `${glass} text-foreground`;
  return (
    <button type="button" onClick={onTap} aria-label={pill.label} className={`flex h-12 max-w-[min(16rem,100%)] shrink-0 items-center gap-2 rounded-full px-4 text-lg font-medium [text-shadow:none] active:opacity-80 ${tone}`}>
      <Icon className="h-5 w-5 shrink-0" aria-hidden />
      <span className="min-w-0 truncate tabular-nums">{pill.text}</span>
    </button>
  );
}
