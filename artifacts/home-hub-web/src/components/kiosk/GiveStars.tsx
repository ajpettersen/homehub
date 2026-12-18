import { FitText } from "./KioskFitText";
import { useCallback, useEffect, useRef, useState } from "react";
import { celebrateStars } from "@/lib/kioskCelebrate";
import { createPortal } from "react-dom";
import { Check, Delete, Loader2, Lock, Minus, Plus, Star, X } from "lucide-react";
import { KioskAvatar } from "./KioskAvatar";
import type { KioskPointsKid } from "./KioskPoints";
import { useKioskPinPad } from "./useKioskPinPad";

// "Give stars": a parent gives a kid a few points at the wall screen, behind
// the screen's exit PIN. The PIN is checked when it's typed (for a quick
// "that's not it") and again with every give, by the server. It's held only
// in this sheet's memory, which forgets it when the sheet closes, and the
// sheet closes itself after IDLE_MS untouched. Give only: taking stars away,
// and giving more than the screen's daily allowance, stay in the app.

const IDLE_MS = 60_000;
const DONE_CLOSE_MS = 5_000;
const STARS_MAX = 20;
const QUICK = [1, 2, 5, 10];
/** Must match STAR_REASONS in api-server/src/lib/kioskStars.ts. */
const REASONS = ["Helping out", "Good listening", "Extra chore", "Being kind", "Great effort"];

interface Picks { kidIds: string[]; count: number; reason: string | null }

type Step =
  | { kind: "nopin" }
  | { kind: "pin"; message: string | null }
  | { kind: "give"; pin: string }
  | { kind: "done"; pin: string; kids: KioskPointsKid[]; stars: number };

function stars(n: number) {
  return `${n} ${n === 1 ? "star" : "stars"}`;
}

/** "Holden", "Holden & Brody", "Holden, Brody & Daphne" (first names). */
function namesText(kids: KioskPointsKid[]): string {
  const names = kids.map(kid => kid.name.split(/\s+/)[0]);
  return names.length <= 1 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} & ${names[names.length - 1]}`;
}

/** The small button by the points line. Opens the sheet over the whole screen. */
export function GiveStarsButton({ kids, pinSet, compact, onGiven }: {
  kids: KioskPointsKid[]; pinSet: boolean; compact: boolean; onGiven: () => void;
}) {
  const [open, setOpen] = useState(false);
  // Stable, so the screen's own re-renders (its clock ticks) don't restart the sheet's idle timer.
  const close = useCallback(() => setOpen(false), []);
  // Drawn inside the wall screen's own element (not <body>), so it's dark when the screen is.
  const button = useRef<HTMLButtonElement | null>(null);
  const host = open ? (button.current?.closest("[data-kiosk-root]") ?? document.body) : null;
  return (
    <>
      <button ref={button} type="button" onClick={() => setOpen(true)} aria-label="Give stars"
        className="flex min-h-12 min-w-12 shrink-0 items-center justify-center gap-0.5 rounded-full bg-muted px-3 text-base font-semibold active:bg-muted/70">
        <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
        <Star className="h-5 w-5 shrink-0 fill-amber-400 text-amber-500" aria-hidden="true" />
      </button>
      {host && createPortal(
        <GiveStarsSheet kids={kids} pinSet={pinSet} compact={compact} onGiven={onGiven} onClose={close} />,
        host,
      )}
    </>
  );
}

function GiveStarsSheet({ kids, pinSet, compact, onGiven, onClose }: {
  kids: KioskPointsKid[]; pinSet: boolean; compact: boolean; onGiven: () => void; onClose: () => void;
}) {
  const [step, setStep] = useState<Step>(pinSet ? { kind: "pin", message: null } : { kind: "nopin" });
  const [touched, setTouched] = useState(0);
  // What's picked survives going back to the PIN (it changed) and "Give more".
  const [picks, setPicks] = useState<Picks>({ kidIds: kids.length === 1 ? [kids[0].memberId] : [], count: 1, reason: null });
  const poke = () => setTouched(n => n + 1);

  // Untouched for a minute: close, which forgets the PIN.
  useEffect(() => {
    const timer = window.setTimeout(onClose, step.kind === "done" ? DONE_CLOSE_MS : IDLE_MS);
    return () => window.clearTimeout(timer);
  }, [step, touched, onClose]);

  const title = step.kind === "nopin" ? "Give stars" : step.kind === "pin" ? "Parent PIN" : step.kind === "give" ? "Give stars" : "Stars given";
  return (
    <div data-kiosk-overlay className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-md" onClick={onClose} onPointerDown={poke}>
      <div role="dialog" aria-modal="true" aria-label={title} onClick={event => event.stopPropagation()}
        className={`flex max-h-full flex-col rounded-[2rem] bg-card shadow-2xl ${compact ? "p-5" : "p-7"} ${step.kind === "give" ? "w-full max-w-4xl" : ""}`}>
        <div className={`flex shrink-0 items-center gap-3 ${compact ? "mb-2" : "mb-4"}`}>
          <h2 className={`flex min-w-0 flex-1 items-center gap-3 font-serif font-semibold ${compact ? "text-2xl" : "text-3xl"}`}>
            {step.kind === "pin" ? <Lock className="h-7 w-7 shrink-0 text-muted-foreground" /> : <Star className="h-8 w-8 shrink-0 fill-amber-400 text-amber-500" />}
            <FitText className="min-w-0 flex-1" min={0.7}>{title}</FitText>
          </h2>
          <button type="button" onClick={onClose} aria-label="Close" className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full active:bg-muted"><X className="h-6 w-6" /></button>
        </div>

        {step.kind === "nopin" && (
          <div className="flex w-[30rem] max-w-full flex-col items-center gap-5 text-center">
            <p className="text-xl leading-relaxed">Giving stars here needs a parent PIN. Set an exit PIN in the HomeHub app: Settings → Wall screen → Exit PIN.</p>
            <button type="button" onClick={onClose} className="min-h-14 rounded-full bg-primary px-10 text-lg font-semibold text-primary-foreground">OK</button>
          </div>
        )}
        {step.kind === "pin" && (
          <PinStep compact={compact} message={step.message} onUnlocked={pin => setStep({ kind: "give", pin })} />
        )}
        {step.kind === "give" && (
          <GiveStep kids={kids} pin={step.pin} compact={compact} picks={picks} setPicks={setPicks}
            onWrongPin={message => setStep({ kind: "pin", message })}
            onGiven={(given, n) => {
              setStep({ kind: "done", pin: step.pin, kids: given, stars: n }); onGiven();
              // Waits until this sheet closes (it marks itself as an overlay), then flies to each kid's chip.
              for (const kid of given) celebrateStars({ kidId: kid.memberId, stars: n, from: { x: window.innerWidth / 2, y: window.innerHeight / 2 } });
            }} />
        )}
        {step.kind === "done" && (
          <div className="flex w-[30rem] max-w-full flex-col items-center gap-4 text-center">
            <span className="flex h-24 w-24 items-center justify-center rounded-full bg-amber-100 dark:bg-amber-500/20"><Star className="h-14 w-14 fill-amber-400 text-amber-500" /></span>
            <p className="max-w-full break-words text-2xl font-semibold">+{stars(step.stars)} for {namesText(step.kids)}</p>
            <div className="mt-2 flex gap-3">
              <button type="button" onClick={() => setStep({ kind: "give", pin: step.pin })} className="min-h-14 rounded-full bg-muted px-8 text-lg font-semibold active:bg-muted/70">Give more</button>
              <button type="button" onClick={onClose} className="min-h-14 rounded-full bg-primary px-10 text-lg font-semibold text-primary-foreground">Done</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * The exit PIN's keypad (same look as Exit's), checked by /api/kiosk/exit-pin,
 * or by `check` (Kids → Money sends the PIN with the move itself): it answers
 * null when the PIN worked, else the words to show.
 */
export function PinStep({ compact, message: initial, onUnlocked, check }: {
  compact: boolean; message: string | null; onUnlocked: (pin: string) => void;
  check?: (pin: string) => Promise<string | null>;
}) {
  // The wake listener hears nothing while the keypad is up (lib/kioskPinPads.ts); the rest of the sheet doesn't pause it.
  useKioskPinPad();
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(initial);

  const submit = async () => {
    if (pin.length < 4 || busy) return;
    setBusy(true);
    setMessage(null);
    try {
      if (check) {
        const problem = await check(pin);
        if (problem === null) { onUnlocked(pin); return; }
        setMessage(problem);
        setPin("");
        return;
      }
      const response = await fetch("/api/kiosk/exit-pin", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pin }),
      });
      if (response.ok) { onUnlocked(pin); return; }
      const body = await response.json().catch(() => null) as { error?: string } | null;
      setMessage(body?.error ?? "That didn't work. Try again.");
      setPin("");
    } catch {
      setMessage("No connection. Try again in a moment.");
    } finally {
      setBusy(false);
    }
  };

  const press = (digit: string) => { setMessage(null); setPin(current => (current.length < 8 ? current + digit : current)); };
  const keyHeight = compact ? "h-14" : "h-16";
  const key = `flex ${keyHeight} items-center justify-center rounded-3xl bg-muted/70 text-3xl font-medium tabular-nums active:bg-muted`;
  return (
    <div className={compact ? "flex items-center gap-6" : "w-[21rem]"}>
      <div className={compact ? "flex w-56 flex-col" : ""}>
        <div className="mb-2 flex h-10 items-center justify-center gap-3" aria-label={`${pin.length} digits entered`}>
          {Array.from({ length: Math.max(4, pin.length) }, (_, index) => (
            <span key={index} className={`h-4 w-4 rounded-full ${index < pin.length ? "bg-foreground" : "bg-muted-foreground/30"}`} />
          ))}
        </div>
        <p role="alert" className={`mb-3 text-center text-base font-medium text-destructive ${compact ? "min-h-12 leading-snug" : "min-h-12 leading-6"}`}>{message}</p>
      </div>
      <div className={`grid grid-cols-3 ${compact ? "w-72 gap-2" : "gap-3"}`}>
        {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map(digit => (
          <button key={digit} type="button" className={key} onClick={() => press(digit)}>{digit}</button>
        ))}
        <button type="button" className={key} onClick={() => setPin(current => current.slice(0, -1))} aria-label="Delete"><Delete className="h-7 w-7" /></button>
        <button type="button" className={key} onClick={() => press("0")}>0</button>
        <button type="button" onClick={() => void submit()} disabled={pin.length < 4 || busy} aria-label="Enter"
          className={`flex ${keyHeight} items-center justify-center rounded-3xl bg-primary text-primary-foreground active:bg-primary/90 disabled:opacity-40`}>
          {busy ? <Loader2 className="h-7 w-7 animate-spin" /> : <Check className="h-8 w-8" />}
        </button>
      </div>
    </div>
  );
}

function KidChoice({ kid, picked, onPick }: { kid: KioskPointsKid; picked: boolean; onPick: () => void }) {
  return (
    <button type="button" onClick={onPick} aria-pressed={picked} aria-label={kid.name}
      className={`flex h-16 min-w-0 items-center gap-3 rounded-full border-2 px-2 pr-4 text-lg font-semibold ${picked ? "border-primary bg-primary/10" : "border-border bg-background active:bg-muted"}`}>
      <KioskAvatar memberId={kid.memberId} name={kid.name} initials={kid.initials} color={kid.color} className="h-11 w-11 text-sm font-semibold" />
      <FitText min={0.7}>{kid.name}</FitText>
    </button>
  );
}

function GiveStep({ kids, pin, compact, picks, setPicks, onWrongPin, onGiven }: {
  kids: KioskPointsKid[]; pin: string; compact: boolean; picks: Picks; setPicks: (update: (current: Picks) => Picks) => void;
  onWrongPin: (message: string) => void; onGiven: (kids: KioskPointsKid[], stars: number) => void;
}) {
  const { kidIds, count, reason } = picks;
  // Several kids at once: one PIN, one request (the same stars each; the day's allowance counts every kid's).
  const toggleKid = (id: string) => setPicks(current => ({ ...current, kidIds: current.kidIds.includes(id) ? current.kidIds.filter(found => found !== id) : [...current.kidIds, id] }));
  const setCount = (next: number | ((n: number) => number)) => setPicks(current => ({ ...current, count: typeof next === "function" ? next(current.count) : next }));
  const setReason = (next: (r: string | null) => string | null) => setPicks(current => ({ ...current, reason: next(current.reason) }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const picked = kids.filter(entry => kidIds.includes(entry.memberId));
  const shownKids = kids.slice(0, 8);

  const give = async () => {
    if (picked.length === 0 || busy) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/kiosk/give-stars", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ memberIds: picked.map(entry => entry.memberId), stars: count, reason, pin }),
      });
      const body = await response.json().catch(() => null) as { error?: string } | null;
      if (response.ok) { onGiven(picked, count); return; }
      // The PIN was changed (or locked) since it was typed: ask again.
      if (response.status === 401 || (response.status === 429 && /PIN/.test(body?.error ?? ""))) { onWrongPin(body?.error ?? "Type the PIN again."); return; }
      setError(body?.error ?? "That didn't work. Try again.");
    } catch {
      setError("No connection. Try again in a moment.");
    } finally {
      setBusy(false);
    }
  };

  const section = compact ? "mb-3" : "mb-5";
  const label = "mb-2 text-base font-medium text-muted-foreground";
  const chip = (on: boolean) => `flex h-14 shrink-0 items-center justify-center rounded-full px-5 text-lg font-semibold ${on ? "bg-primary text-primary-foreground" : "bg-muted active:bg-muted/70"}`;
  return (
    <div className="flex min-h-0 flex-col">
      <div className={section}>
        <p className={label}>Who (pick one or more)</p>
        <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(11rem, 1fr))" }}>
          {shownKids.map(entry => <KidChoice key={entry.memberId} kid={entry} picked={kidIds.includes(entry.memberId)} onPick={() => { toggleKid(entry.memberId); setError(null); }} />)}
        </div>
      </div>
      <div className={section}>
        <p className={label}>How many</p>
        <div className="flex flex-wrap items-center gap-3">
          {QUICK.map(n => <button key={n} type="button" onClick={() => setCount(n)} className={`${chip(count === n)} w-16 px-0 tabular-nums`}>{n}</button>)}
          <span className="mx-1 h-10 w-px bg-border" aria-hidden="true" />
          <button type="button" onClick={() => setCount(n => Math.max(1, n - 1))} disabled={count <= 1} aria-label="One fewer" className="flex h-14 w-14 items-center justify-center rounded-full bg-muted active:bg-muted/70 disabled:opacity-40"><Minus className="h-6 w-6" /></button>
          <span className="w-12 text-center text-3xl font-semibold tabular-nums" aria-live="polite">{count}</span>
          <button type="button" onClick={() => setCount(n => Math.min(STARS_MAX, n + 1))} disabled={count >= STARS_MAX} aria-label="One more" className="flex h-14 w-14 items-center justify-center rounded-full bg-muted active:bg-muted/70 disabled:opacity-40"><Plus className="h-6 w-6" /></button>
        </div>
      </div>
      <div className={section}>
        <p className={label}>For (optional)</p>
        <div className="flex flex-wrap gap-3">
          {REASONS.map(entry => (
            <button key={entry} type="button" onClick={() => setReason(current => (current === entry ? null : entry))} aria-pressed={reason === entry} className={chip(reason === entry)}>{entry}</button>
          ))}
        </div>
      </div>
      <p role="alert" className="mb-2 min-h-12 shrink-0 text-base font-medium leading-6 text-destructive">{error}</p>
      <div className="flex shrink-0 justify-end">
        <button type="button" onClick={() => void give()} disabled={picked.length === 0 || busy}
          className="flex min-h-16 min-w-0 max-w-full shrink items-center gap-2 rounded-full bg-primary px-8 text-xl font-semibold text-primary-foreground active:bg-primary/90 disabled:opacity-40">
          {busy ? <Loader2 className="h-6 w-6 animate-spin" /> : <Star className="h-6 w-6 fill-amber-300 text-amber-300" />}
          <FitText min={0.75}>{picked.length ? `Give ${stars(count)} to ${picked.length > 2 ? `${picked.length} kids` : namesText(picked)}` : "Pick who"}</FitText>
        </button>
      </div>
    </div>
  );
}
