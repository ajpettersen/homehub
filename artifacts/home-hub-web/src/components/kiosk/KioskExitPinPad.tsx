// The exit PIN pad (Settings → Wall screen → Exit PIN), shown when the clock is held.

import { useEffect, useState } from "react";
import { Check, Delete, X, Loader2 } from "lucide-react";
import { isWallScreenApp, signOut } from "@/lib/wallScreen";
import { GLASS } from "./kioskLayout";
import { useKioskPinPad } from "./useKioskPinPad";

const PIN_IDLE_MS = 30_000;

/** `compact`: a short window, so the title and dots sit beside a slimmer keypad instead of above it. */
export function ExitPinPad({ onClose, compact = false }: { onClose: () => void; compact?: boolean }) {
  // The wake listener hears nothing while this is open (lib/kioskPinPads.ts).
  useKioskPinPad();
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(onClose, PIN_IDLE_MS);
    return () => window.clearTimeout(timer);
  }, [pin, onClose]);

  const submit = async () => {
    if (pin.length < 4 || busy) return;
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch("/api/kiosk/exit-pin", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pin }),
      });
      if (response.ok) {
        // The PIN only lets someone leave the wall screen: on the wall app the app must still ask for its
        // own sign-in, even if a sign-out from earlier didn't go through.
        if (isWallScreenApp()) await signOut();
        window.location.href = "/";
        return;
      }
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
    <div data-kiosk-overlay className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-md" role="dialog" aria-modal="true" aria-label="Enter the exit PIN">
      <div className={`rounded-[2rem] ${compact ? "flex items-center gap-6 p-5" : "w-[24rem] p-6"} ${GLASS} bg-white/90 dark:bg-neutral-900/85`}>
        <div className={compact ? "flex w-56 flex-col" : ""}>
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-xl font-semibold">Exit PIN</h2>
            <button type="button" onClick={onClose} aria-label="Cancel" className="flex h-12 w-12 items-center justify-center rounded-full active:bg-muted"><X className="h-6 w-6" /></button>
          </div>
          <div className="mb-2 flex h-10 items-center justify-center gap-3" aria-label={`${pin.length} digits entered`}>
            {Array.from({ length: Math.max(4, pin.length) }, (_, index) => (
              <span key={index} className={`h-4 w-4 rounded-full ${index < pin.length ? "bg-foreground" : "bg-muted-foreground/30"}`} />
            ))}
          </div>
          <p role="alert" className={`mb-3 text-center text-base font-medium text-destructive ${compact ? "min-h-6 leading-snug" : "h-6"}`}>{message}</p>
        </div>
        <div className={`grid grid-cols-3 ${compact ? "w-72 gap-2" : "gap-3"}`}>
          {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map(digit => (
            <button key={digit} type="button" className={key} onClick={() => press(digit)}>{digit}</button>
          ))}
          <button type="button" className={key} onClick={() => setPin(current => current.slice(0, -1))} aria-label="Delete"><Delete className="h-7 w-7" /></button>
          <button type="button" className={key} onClick={() => press("0")}>0</button>
          <button
            type="button"
            onClick={() => void submit()}
            disabled={pin.length < 4 || busy}
            aria-label="Enter"
            className={`flex ${keyHeight} items-center justify-center rounded-3xl bg-primary text-primary-foreground active:bg-primary/90 disabled:opacity-40`}
          >
            {busy ? <Loader2 className="h-7 w-7 animate-spin" /> : <Check className="h-8 w-8" />}
          </button>
        </div>
      </div>
    </div>
  );
}
