// The gym screen's number pad: one big keypad over the cards for typing a number with no keyboard and no
// scrolling. A kid's score for an exercise that keeps one (personal bests, AJ 2026-12-24) and the parents'
// weights (one tab per person, −5 / ½ / +5) use it. It knows nothing about what's typed: a `format` says how the digits read and what
// number they make, `onSave` saves it. The X, or 30 s untouched, closes it. While it's up the wake listener hears
// nothing (useKioskPinPad) and the congratulations wait (it's marked as an overlay).

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, Delete, Loader2, X } from "lucide-react";
import { GLASS } from "./kioskLayout";
import { useKioskPinPad } from "./useKioskPinPad";
import { padSaveReady } from "@/lib/gymScreen";

/** How a pad reads what's typed: the display for the digits, and the number they make (null: not one yet). */
export interface PadFormat {
  maxDigits: number;
  display: (digits: string) => string;
  value: (digits: string) => number | null;
  /** A short line under the display (how to type a time, say). */
  hint?: string;
  /** What a digit key makes of the digits so far (default: added at the end, up to maxDigits). */
  press?: (current: string, digit: string) => string;
  /** A row of quick keys over the digits ("−5", "½", "+5"), each turning the digits into new ones. */
  tools?: Array<{ label: string; aria: string; apply: (current: string) => string }>;
}

/** The pad closes itself after this long untouched. */
export const NUMBER_PAD_IDLE_MS = 30_000;

export function KioskGymNumberPad({ label, heading, aside, format, initial = "", settleMs = 0, compact, wide, onSave, onClose }: {
  /** For screen readers: "Holden's score for Make 10 free throws". */
  label: string;
  /** Who and what, above the display. */
  heading: ReactNode;
  /** Under the display: the best to beat, say. */
  aside?: ReactNode;
  format: PadFormat;
  /** What the display starts with (a person's last weight). Typing replaces it. */
  initial?: string;
  /** Save is held (shown inactive) this long after the pad appears: the weight pad moving on to the next person. */
  settleMs?: number;
  /** A short window: slimmer keys. */
  compact: boolean;
  /** Landscape: the words beside the keys. */
  wide: boolean;
  /** Saves the number; resolves to null when done (the caller closes the pad), else what to say. */
  onSave: (value: number) => Promise<string | null>;
  onClose: () => void;
}) {
  useKioskPinPad();
  const [digits, setDigits] = useState(initial);
  const openedAt = useRef(Date.now());
  const [settled, setSettled] = useState(settleMs <= 0);
  useEffect(() => {
    if (settled) return;
    const timer = window.setTimeout(() => setSettled(true), settleMs);
    return () => window.clearTimeout(timer);
  }, [settled, settleMs]);
  // The first digit typed replaces a prefilled value; the quick keys work on it.
  const fresh = useRef(initial !== "");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [touched, setTouched] = useState(() => Date.now());
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  // 30 s untouched: it closes, typed digits and all.
  useEffect(() => {
    if (busy) return;
    const timer = window.setTimeout(() => closeRef.current(), NUMBER_PAD_IDLE_MS);
    return () => window.clearTimeout(timer);
  }, [touched, busy]);

  const value = format.value(digits);
  const press = (digit: string) => {
    if (busy) return;
    setMessage(null);
    const replace = fresh.current;
    fresh.current = false;
    setDigits(current => {
      const from = replace ? "" : current;
      if (format.press) return format.press(from, digit);
      const next = from === "0" ? digit : from + digit;
      return next.length <= format.maxDigits ? next : from;
    });
  };
  const save = async () => {
    // A tap meant for the last person's Save must not save this one (checked by the clock too, not only the state).
    if (busy || value === null || !settled || !padSaveReady(openedAt.current, Date.now(), settleMs)) return;
    setBusy(true);
    setMessage(null);
    try {
      const problem = await onSave(value);
      if (problem) setMessage(problem);
    } catch {
      setMessage("Couldn't reach HomeHub. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const keyHeight = compact ? "h-14" : "h-16";
  const key = `flex ${keyHeight} items-center justify-center rounded-3xl bg-muted/70 ring-1 ring-inset ring-foreground/10 text-3xl font-medium tabular-nums active:bg-muted disabled:opacity-50`;
  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-background/60 p-4 backdrop-blur-md"
      role="dialog" aria-modal="true" aria-label={label} data-kiosk-overlay data-testid="gym-number-pad"
      onPointerDown={() => setTouched(Date.now())}>
      <button type="button" onClick={onClose} aria-label="Close"
        className="absolute right-4 top-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-muted/80 text-foreground active:bg-muted">
        <X className="h-6 w-6" />
      </button>
      <section className={`max-h-full rounded-[2rem] ${GLASS} ${wide ? "flex items-center gap-8 px-8 py-6" : "w-full max-w-[26rem] px-6 py-6"}`}>
        <div className={`flex min-w-0 flex-col ${wide ? "w-[17rem]" : "items-center text-center"}`}>
          {heading}
          <p className="mt-3 text-6xl font-bold leading-none tabular-nums" aria-live="polite" data-testid="gym-number-pad-display">{format.display(digits)}</p>
          {format.hint && <p className="mt-2 text-base leading-snug text-muted-foreground">{format.hint}</p>}
          {aside}
          {/* Room for the message always, so the keys never move under a finger. */}
          <p role="alert" className="mt-2 min-h-6 text-base font-medium leading-snug text-destructive">{message}</p>
        </div>
        <div className={`grid grid-cols-3 ${compact ? "gap-2" : "gap-3"} ${wide ? "w-[min(20rem,36vw)]" : "mt-3 w-full"}`}>
          {format.tools?.map(tool => (
            <button key={tool.label} type="button" aria-label={tool.aria} disabled={busy}
              onClick={() => { setMessage(null); fresh.current = false; setDigits(current => tool.apply(current)); }}
              className={`${key} ${compact ? "!h-12" : "!h-14"} !text-2xl font-semibold`}>{tool.label}</button>
          ))}
          {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map(digit => (
            <button key={digit} type="button" className={key} disabled={busy} onClick={() => press(digit)}>{digit}</button>
          ))}
          <button type="button" className={key} disabled={busy || !digits} onClick={() => { setMessage(null); fresh.current = false; setDigits(current => current.slice(0, -1)); }} aria-label="Delete">
            <Delete className="h-7 w-7" />
          </button>
          <button type="button" className={key} disabled={busy} onClick={() => press("0")}>0</button>
          <button type="button" onClick={() => void save()} disabled={value === null || busy || !settled} aria-label="Save" data-settling={settled ? undefined : ""}
            className={`flex ${keyHeight} items-center justify-center gap-1 rounded-3xl bg-primary text-xl font-semibold text-primary-foreground active:bg-primary/90 disabled:opacity-40`}>
            {busy ? <Loader2 className="h-7 w-7 animate-spin" /> : <><Check className="h-7 w-7" /> Save</>}
          </button>
        </div>
      </section>
    </div>
  );
}
