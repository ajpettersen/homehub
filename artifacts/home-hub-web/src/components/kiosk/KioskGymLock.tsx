// The gym screen's Workouts tab while its PIN guards them (Settings → Wall
// screen → Screens → Unlock PIN): a frosted card with the keypad. The PIN is
// checked by the server (POST /api/kiosk/gym/unlock), which sends no workouts
// until it's right. Music stays open without it, and so do the kids' workouts:
// on a day with one, this keypad opens over their cards from the parents'
// locked card (`parentsOnly`).

import { useEffect, useState } from "react";
import { Check, Delete, Loader2, Lock } from "lucide-react";
import { GLASS } from "./kioskLayout";
import { KIOSK_TEXT } from "./kioskSizes";
import { useKioskPinPad } from "./useKioskPinPad";

const PIN_LENGTH = 4;
/** A half-typed PIN clears itself after this long untouched. */
const PIN_IDLE_MS = 30_000;

export function KioskGymLock({ onUnlock, wide, compact, preview = false, parentsOnly = false }: {
  /** Resolves to null once unlocked, else what to say ("That PIN isn't right."). */
  onUnlock: (pin: string) => Promise<string | null>;
  /** Landscape: the words beside the keypad. */
  wide: boolean;
  /** A short window: slimmer keys. */
  compact: boolean;
  /** The signed-in preview: any four digits open it, and it says so. */
  preview?: boolean;
  /** Over the kids' cards: it guards only the parents' workouts, and says so. */
  parentsOnly?: boolean;
}) {
  // The wake listener hears nothing while a keypad is up (lib/kioskPinPads.ts); the gym screen has none yet.
  useKioskPinPad();
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    if (!pin) return;
    const timer = window.setTimeout(() => setPin(""), PIN_IDLE_MS);
    return () => window.clearTimeout(timer);
  }, [pin]);

  const submit = async (typed: string) => {
    if (typed.length !== PIN_LENGTH || busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const problem = await onUnlock(typed);
      if (problem) { setMessage(problem); setPin(""); }
    } finally {
      setBusy(false);
    }
  };

  const press = (digit: string) => {
    if (busy) return;
    setMessage(null);
    const next = pin.length < PIN_LENGTH ? pin + digit : pin;
    setPin(next);
    // Four digits: checked at once, no Enter needed.
    if (next.length === PIN_LENGTH && next !== pin) void submit(next);
  };

  const keyHeight = compact ? "h-14" : "h-16";
  const key = `flex ${keyHeight} items-center justify-center rounded-3xl bg-muted/70 ring-1 ring-inset ring-foreground/10 text-3xl font-medium tabular-nums active:bg-muted disabled:opacity-50`;
  return (
    <div className="flex h-full min-h-0 items-center justify-center" data-testid="gym-lock">
      <section
        aria-label={parentsOnly ? "Parents' workouts are locked" : "Workouts are locked"}
        className={`rounded-[2rem] ${GLASS} ${wide ? "flex items-center gap-8 px-8 py-6" : "w-full max-w-[26rem] px-6 py-6"}`}
      >
        <div className={`flex flex-col ${wide ? "w-[17rem]" : "items-center text-center"}`}>
          <span className="mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/12 text-primary"><Lock className="h-6 w-6" aria-hidden /></span>
          <h2 className="text-2xl font-semibold leading-tight">{parentsOnly ? "Parents' workouts are locked" : "Workouts are locked"}</h2>
          <p className={`mt-1 text-muted-foreground ${KIOSK_TEXT.body}`}>
            {preview
              ? "In this preview, any four digits open it."
              : parentsOnly ? "Type the PIN to see them. The kids' workouts and music work without it." : "Type the PIN to see today's workouts. Music works without it."}
          </p>
          <div className={`mt-4 flex h-8 items-center gap-3 ${wide ? "" : "justify-center"}`} aria-label={`${pin.length} of ${PIN_LENGTH} digits entered`}>
            {Array.from({ length: PIN_LENGTH }, (_, index) => (
              <span key={index} className={`h-4 w-4 rounded-full ${index < pin.length ? "bg-foreground" : "bg-muted-foreground/30"}`} />
            ))}
            {busy && <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" aria-label="Checking" />}
          </div>
          {/* Room for the message always, so the keypad never moves under a finger. */}
          <p role="alert" className="mt-2 min-h-6 text-base font-medium leading-snug text-destructive">{message}</p>
        </div>
        <div className={`grid grid-cols-3 ${compact ? "gap-2" : "gap-3"} ${wide ? "w-[min(20rem,36vw)]" : "mt-3 w-full"}`}>
          {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map(digit => (
            <button key={digit} type="button" className={key} disabled={busy} onClick={() => press(digit)}>{digit}</button>
          ))}
          <button type="button" className={key} disabled={busy || !pin} onClick={() => { setMessage(null); setPin(current => current.slice(0, -1)); }} aria-label="Delete">
            <Delete className="h-7 w-7" />
          </button>
          <button type="button" className={key} disabled={busy} onClick={() => press("0")}>0</button>
          <button
            type="button"
            onClick={() => void submit(pin)}
            disabled={pin.length < PIN_LENGTH || busy}
            aria-label="Unlock"
            className={`flex ${keyHeight} items-center justify-center rounded-3xl bg-primary text-primary-foreground active:bg-primary/90 disabled:opacity-40`}
          >
            <Check className="h-8 w-8" />
          </button>
        </div>
      </section>
    </div>
  );
}
