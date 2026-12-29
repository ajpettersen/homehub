import { FitPillText, FitText, usePillWidths } from "./KioskFitText";
import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { AlertTriangle, BellRing, Bus, Car, Cctv, CloudRain, Disc3, ListChecks, Megaphone, Newspaper, Printer, Thermometer, WifiOff, X, type LucideIcon } from "lucide-react";
import { announce, playChime, playSoftNote } from "@/lib/kioskAudio";
import { START_WORD } from "@/lib/kioskGameChant";
import { hypeCardHidden, hypeInterrupted } from "@/lib/kioskGameHype";
import { isQuietHour, popupMemoryAfter, popupMemoryReopened, popupOrder, popupShowing, urgentPopupKeys, type HomePill, type PopupItem, type PopupMemoryMap as Memory, type PopupTone } from "@/lib/kioskPopups";
import { KioskGameHypeButton } from "./KioskGameHype";
import { stopGameHype, useGameHype } from "./kioskGameHypePlayer";
import { KioskRadarButton } from "./KioskRadar";
import { KioskVacuumCard } from "./KioskVacuumCard";
import { useScreenShape } from "./kioskLayout";

// ── Pop-ups: thermostat alerts, a routine starting, "leave by", rain on the way ──
// ── someone at the door, motion at a camera, a game about to start (its hype button and chant), ──
// ── the vacuum cleaning (its Pause, Resume and Send home), and a 3D print that's done ──
//
// Pinned at the top of every tab, like reminders. Each one chimes (and says
// its line) once, can be closed, and closes itself after POPUP_SHOW_MS (or
// its own showMs: the game's stays until the start). What
// was said and closed is kept in localStorage, so a reload doesn't repeat it;
// nothing chimes from 10 pm to 6 am. Motion at a camera is quieter: one soft
// note, no line, and only when nothing louder came up with it. A pop-up whose thing is over (an alert
// that cleared, rain that started) leaves the list and closes at once. The
// lines and the memory rules come from lib/kioskPopups.ts.

const STORE_KEY = "homehub.kiosk.popups";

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

/** Brings a closed pop-up back, already said (Home's game pill). */
export function reopenPopup(key: string): void {
  const next = popupMemoryReopened(memory, key, Date.now());
  if (next) write(next);
}

/** Keeps the memory in step with what's active now and returns the pop-ups to show. */
function sync(items: PopupItem[], now: number): void {
  const next = popupMemoryAfter(memory, items, now);
  if (next) write(next);
}

/** The pop-ups still up (not closed), in the order given. Re-renders when one is closed. */
export function useOpenPopups(items: PopupItem[], now: Date): PopupItem[] {
  const snapshot = useSyncExternalStore(subscribe, () => memory);
  const time = now.getTime();
  const signature = items.map(item => item.key).join("|");
  useEffect(() => { sync(items, time); }, [signature, time]); // eslint-disable-line react-hooks/exhaustive-deps
  // Someone at the door, then thermostat alerts, then leaving and the game, then motion, then the rest (popupOrder).
  return useMemo(() => popupOrder(items.filter(item => {
    const entry = snapshot[item.key];
    return !entry ? true : popupShowing(entry, time);
  })), [items, snapshot, time]);
}

/** Which of these keys' pop-ups are still up (Home hides a pill while its pop-up shows). */
export function usePopupsShowing(keys: Array<string | undefined>, now: Date): boolean[] {
  const snapshot = useSyncExternalStore(subscribe, () => memory);
  return keys.map(key => popupShowing(key ? snapshot[key] : undefined, now.getTime()));
}

/** Whether the pop-up with this key is showing (Home's pill waits while it is). */
export function usePopupShowing(key: string | undefined, now: Date): boolean {
  const snapshot = useSyncExternalStore(subscribe, () => memory);
  return popupShowing(key ? snapshot[key] : undefined, now.getTime());
}

const TONE: Record<PopupTone, string> = {
  red: "bg-red-600 text-white",
  amber: "bg-amber-500/20 text-amber-700 dark:text-amber-300",
  sky: "bg-sky-500/15 text-sky-700 dark:text-sky-300",
  primary: "bg-primary/12 text-primary",
};

/**
 * Someone at the door gets a solid badge, like a thermostat alert's, and motion at a camera a lighter title
 * (below), so side by side the ring reads first and the motion as the calmer one (the same glass, size and
 * colours otherwise; on a photo the title stays the foreground colour that test:themes proves).
 */
function badgeFor(item: PopupItem): string {
  return item.kind === "doorbell" && !item.soft ? "bg-amber-600 text-white" : TONE[item.tone];
}

function iconFor(item: PopupItem): LucideIcon {
  if (item.kind === "thermostat") return item.key === "thermostat:sign-in" || item.title.includes("isn't reporting") ? WifiOff : AlertTriangle;
  if (item.kind === "routine") return ListChecks;
  if (item.kind === "leave") return Car;
  if (item.kind === "doorbell") return item.soft ? Cctv : BellRing;
  if (item.kind === "game") return item.news ? Newspaper : Megaphone;
  if (item.kind === "vacuum") return item.tone === "amber" ? AlertTriangle : Disc3;
  if (item.kind === "printer") return Printer;
  return CloudRain;
}

/** What a game title's start begins with: the sport's word, or a late game's (startWhen). */
const TITLE_STARTS = [...Object.values(START_WORD), "tonight", "today"];

/**
 * A game's title with its start in one piece: "Wolves ·" then "tip-off at 7:00" (or a late game's "tonight at 9:30"),
 * never "7:00" alone on the last line (a long team name beside a second pop-up did that). Only the
 * team's words wrap, and the "·" stays with them.
 * The start is at most about 130 px at the card's smallest type ("puck drop at 12:05"), and a game card's words
 * always have at least that.
 */
function gameTitle(title: string): React.ReactNode {
  const start = TITLE_STARTS.find(word => title.includes(` · ${word} at `));
  const split = start ? title.lastIndexOf(` · ${start} at `) : -1;
  if (split <= 0) return title;
  return <>{title.slice(0, split)}{"\u00a0· "}<span className="whitespace-nowrap">{title.slice(split + 3)}</span></>;
}

/**
 * The pop-ups, pinned above the tab. `onOpen` is what tapping one does
 * (open the thermostats or the routines); closing never needs a tap through.
 * `onClose` hears every close by a tap (the X, or a tap on the pop-up itself),
 * so the game's chant and hype can stop. The game's pop-up isn't one button:
 * its "Hype us up!" button sits in it, so only the X closes it (a tap that
 * just misses the button mustn't). A hype whose card isn't among the ones
 * shown stops (hypeCardHidden).
 */
export function KioskPopups({ items, now, short = false, glass, onOpen, onClose, warnings = [] }: {
  items: PopupItem[]; now: Date; short?: boolean; glass: string;
  onOpen: (item: PopupItem) => void;
  onClose?: (item: PopupItem) => void;
  /** Weather warnings up now (their ids): a new one ends a show too. */
  warnings?: readonly string[];
}) {
  const open = useOpenPopups(items, now);
  const shape = useScreenShape();
  // At most two at once; the rest wait their turn (each closes itself in a few minutes). Two sit side by side on
  // a landscape screen: stacked, each a full-width bar of mostly empty glass, they cost Home a chore row.
  const shown = open.slice(0, 2);
  // The hype's Stop is on its game's card: pushed out by two pop-ups ahead of it, the hype stops too.
  const hype = useGameHype();
  const hypeHidden = hypeCardHidden(hype.playing, shown.map(item => item.key));
  useEffect(() => { if (hypeHidden) stopGameHype(); }, [hypeHidden]);
  // The show fills the screen, over these pop-ups: a new ring, thermostat alert, "leave by" or weather warning ends
  // it, before that one's chime and line below. What was already up when it began doesn't.
  const urgent = [...urgentPopupKeys(open), ...warnings.map(id => `weather:${id}`)].join("|");
  const before = useRef<ReadonlySet<string> | null>(null);
  useEffect(() => {
    const keys = urgent ? urgent.split("|") : [];
    if (!hype.playing) before.current = null;
    else if (!before.current) before.current = new Set(keys);
    else if (hypeInterrupted(before.current, keys)) stopGameHype();
  }, [hype.playing, urgent]);

  // Chime and say each one once, together, outside quiet hours.
  const unsaid = open.filter(item => !memory[item.key]?.said).map(item => item.key).join("|");
  useEffect(() => {
    if (!unsaid || isQuietHour(new Date())) return;
    const toSay = open.filter(item => memory[item.key] && !memory[item.key].said);
    if (toSay.length === 0) return;
    const next = { ...memory };
    for (const item of toSay) next[item.key] = { ...next[item.key], said: true };
    write(next);
    // A silent one (the game-time chant) brings its own sound.
    const loud = toSay.filter(item => !item.silent);
    if (loud.length === 0) return;
    // Motion at a camera is quieter: when only motion came up (perhaps with a silent game card), the soft note and
    // nothing said; with anything louder, that one's chime covers it.
    const chimed = loud.filter(item => !item.soft);
    if (chimed.length === 0) { playSoftNote(); return; }
    // One chime, then each line (a sign-in notice has none: just the chime).
    const lines = chimed.map(item => item.speak).filter(Boolean).join(" ");
    void (lines ? announce(lines) : playChime("reminder"));
  }, [unsaid]); // eslint-disable-line react-hooks/exhaustive-deps

  if (open.length === 0) return null;
  return (
    <ul className={`mx-6 mb-3 grid ${shown.length === 2 && shape.wide ? "grid-cols-2" : ""} ${short ? "gap-2" : "gap-3"}`} aria-live="polite" aria-label="Heads up">
      {shown.map(item => {
        const Icon = iconFor(item);
        return (
          // The game's card is drawn on the right of two, or on top when they stack, whichever is more urgent: its Stop
          // stays where it was when another pop-up arrives in the middle of a show.
          <li key={item.key} className={`flex min-h-16 min-w-0 items-center gap-4 rounded-[1.5rem] pl-3 pr-2 motion-safe:animate-in motion-safe:slide-in-from-top-4 ${item.kind === "game" ? (shape.wide ? "order-last" : "order-first") : ""} ${glass}`}>
            {item.kind === "vacuum" ? (
              // Like the game's: its buttons sit in it, so only the X closes it.
              <KioskVacuumCard item={item} Icon={Icon} badge={TONE[item.tone]} />
            ) : item.kind === "game" ? (
              // The words, then the big button; the button wraps under them when the card is narrow.
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-4 gap-y-2 self-stretch py-2">
                <div className="flex min-w-[min(100%,12rem)] flex-1 items-center gap-4">
                  <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full ${TONE[item.tone]}`}><Icon className="h-6 w-6" aria-hidden /></span>
                  <span className="min-w-0 flex-1">
                    <FitText className="text-xl font-semibold leading-tight" min={0.8}>{gameTitle(item.title)}</FitText>
                    {item.detail && <FitText className="text-base text-muted-foreground" min={0.9}>{item.detail}</FitText>}
                  </span>
                </div>
                <KioskGameHypeButton popupKey={item.key} now={now} news={item.news} />
              </div>
            ) : (
              /* As tall as the card, so a tap anywhere on it counts, not just near the words. */
              <button type="button" onClick={() => { closePopup(item.key); onClose?.(item); onOpen(item); }} className="flex min-w-0 flex-1 items-center gap-4 self-stretch text-left" disabled={item.kind === "rain" || item.kind === "leave" || item.kind === "printer" || (item.kind === "doorbell" && !item.cameraKey)}>
                <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-full ${badgeFor(item)}`}><Icon className="h-6 w-6" aria-hidden /></span>
                {/* Room above and below the words, so a title that wraps (a long camera name, a narrow screen) grows the
                    card instead of touching its edges; one line still fits the 64 px card. A motion title is in the
                    regular weight of a row (KIOSK_TEXT), the others in the semibold of a heading. */}
                <span className="min-w-0 flex-1 py-1.5">
                  <FitText className={`text-xl leading-tight ${item.soft ? "font-normal" : "font-semibold"}`} min={0.8}>{item.title}</FitText>
                  {item.detail && <FitText className="text-base text-muted-foreground" min={0.9}>{item.detail}</FitText>}
                </span>
              </button>
            )}
            {item.kind === "rain" && <KioskRadarButton show />}
            <button type="button" onClick={() => { closePopup(item.key); onClose?.(item); }} aria-label={`Close: ${item.title}`} className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full text-muted-foreground active:bg-muted">
              <X className="h-6 w-6" aria-hidden />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

const PILL_ICON: Record<HomePill["kind"] | "departure", LucideIcon> = { thermostat: Thermometer, routine: ListChecks, leave: Car, game: Megaphone, vacuum: Disc3, departure: Bus };

/** A small pill on Home's clock: something still going on after its pop-up closed. */
export function HomePillButton({ pill, now, glass, onTap, tall = false }: {
  pill: HomePill; now: Date; glass: string; onTap: () => void;
  /** In a short window's bar, sharing a row with another pill: its words may take four lines (FitPillText). */
  tall?: boolean;
}) {
  const waiting = usePopupShowing(pill.popupKey, now);
  const widths = usePillWidths(pill.text);
  if (waiting) return null;
  const Icon = pill.news ? Newspaper : PILL_ICON[pill.kind];
  const tone = pill.tone === "red" ? "bg-red-600 text-white border-transparent" : pill.tone === "amber" ? "bg-amber-100/95 text-amber-900 dark:bg-amber-500/30 dark:text-amber-50" : `${glass} text-foreground`;
  return (
    <button type="button" onClick={onTap} aria-label={pill.label} style={tall ? widths : undefined} className={`flex min-h-12 max-w-[min(16rem,100%)] shrink-0 items-center gap-2 rounded-full px-4 text-left text-lg font-medium [text-shadow:none] active:opacity-80 ${tone}`}>
      <Icon className="h-5 w-5 shrink-0" aria-hidden />
      {/* Smaller and on more lines rather than "…" ("Morning · Holden & Daphne" names who's still going), never
          taller than the clock's row has room for. */}
      <FitPillText text={pill.text} tall={tall} />
    </button>
  );
}
