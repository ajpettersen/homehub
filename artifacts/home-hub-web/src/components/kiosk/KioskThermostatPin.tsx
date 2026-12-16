// The parent PIN for one thermostat change at the wall screen. Asked every
// time: the PIN goes with the change itself (POST /api/kiosk/thermostats/change)
// and is checked there, sharing Exit's and Give stars' misses and lock. It's
// never kept after the sheet closes, and nothing reusable comes back.

import { useEffect, useRef, useState } from "react";
import { Check, Delete, Loader2, Lock, X } from "lucide-react";
import { kioskDegrees, reloadKioskThermostats } from "./KioskThermostats";
import type { SetpointKind } from "./kioskThermostatControl";
import { useKioskPinPad } from "./useKioskPinPad";

export type ThermostatAsk =
  | { key: string; where: string; kind: SetpointKind; value: number; unit: "F" | "C"; resume?: undefined; /** Auto: say which setpoint. */ both?: boolean }
  | { key: string; where: string; resume: true; unit: "F" | "C" };

const IDLE_MS = 45_000;

/** "Set Main floor to 70°"; in auto, "Set Upstairs cooling to 75°". */
export function askLine(ask: ThermostatAsk): string {
  if (ask.resume) return `Put ${ask.where} back on its schedule`;
  const which = ask.both ? ` ${ask.kind === "heat" ? "heating" : "cooling"}` : "";
  return `Set ${ask.where}${which} to ${kioskDegrees(ask.value, ask.unit)}`;
}

export function ThermostatPinSheet({ ask, onClose, onDone, onProblem }: {
  ask: ThermostatAsk;
  onClose: () => void;
  /** It worked: a short line for the panel ("Home set to 70° until the next schedule."). */
  onDone: (text: string) => void;
  /** Anything but a wrong PIN: the sheet closes and the panel says why. */
  onProblem: (text: string) => void;
}) {
  // The wake listener hears nothing while this is open (lib/kioskPinPads.ts).
  useKioskPinPad();
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  // The latest onClose, so a parent re-render (the clock, a summary refresh)
  // doesn't restart the idle timer: only a key press or an answer does.
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (busy) return;
    const timer = window.setTimeout(() => closeRef.current(), IDLE_MS);
    return () => window.clearTimeout(timer);
  }, [pin, busy, message]);

  const submit = async () => {
    if (pin.length < 4 || busy) return;
    setBusy(true);
    setMessage(null);
    const body = ask.resume
      ? { key: ask.key, resume: true, pin }
      : { key: ask.key, [ask.kind]: ask.value, pin };
    try {
      const response = await fetch("/api/kiosk/thermostats/change", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
      });
      const answer = await response.json().catch(() => null) as { error?: string; problem?: string } | null;
      if (response.ok) {
        reloadKioskThermostats();
        onDone(ask.resume ? `${ask.where} is back on its schedule.` : `${ask.where}${ask.both ? (ask.kind === "heat" ? " heating" : " cooling") : ""} set to ${kioskDegrees(ask.value, ask.unit)} until the next schedule.`);
        return;
      }
      // A wrong PIN (or too many) stays here; anything else is the thermostat's answer, shown on its panel.
      if (response.status === 401 || answer?.problem === "locked") {
        setMessage(answer?.error ?? "That PIN isn't right.");
        setPin("");
        return;
      }
      if (answer?.problem === "mode_changed" || answer?.problem === "not_found") reloadKioskThermostats();
      onProblem(answer?.error ?? "That didn't work. Try again in a minute.");
    } catch {
      setMessage("No connection. Try again in a moment.");
    } finally {
      setBusy(false);
    }
  };

  const press = (digit: string) => { setMessage(null); setPin(current => (current.length < 8 ? current + digit : current)); };
  const key = "flex h-16 items-center justify-center rounded-3xl bg-muted/70 text-3xl font-medium tabular-nums active:bg-muted";
  return (
    <div data-kiosk-overlay className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-md" onClick={busy ? undefined : onClose}>
      <div role="dialog" aria-modal="true" aria-label="Parent PIN" onClick={event => event.stopPropagation()}
        className="flex max-h-full w-[23rem] max-w-full flex-col rounded-[2rem] bg-card p-6 text-card-foreground shadow-2xl" data-testid="kiosk-thermostat-pin">
        <div className="mb-1 flex shrink-0 items-center gap-3">
          <h2 className="flex min-w-0 flex-1 items-center gap-3 font-serif text-3xl font-semibold">
            <Lock className="h-7 w-7 shrink-0 text-muted-foreground" /><span className="truncate">Parent PIN</span>
          </h2>
          <button type="button" onClick={onClose} disabled={busy} aria-label="Close" className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full active:bg-muted"><X className="h-6 w-6" /></button>
        </div>
        <p className="mb-2 line-clamp-2 min-h-[3.5rem] text-lg leading-7 text-muted-foreground">{askLine(ask)}</p>
        <div className="mb-2 flex h-10 items-center justify-center gap-3" aria-label={`${pin.length} digits entered`}>
          {Array.from({ length: Math.max(4, pin.length) }, (_, index) => (
            <span key={index} className={`h-4 w-4 rounded-full ${index < pin.length ? "bg-foreground" : "bg-muted-foreground/30"}`} />
          ))}
        </div>
        <p role="alert" className="mb-3 line-clamp-2 h-12 text-center text-base font-medium leading-6 text-destructive">{message}</p>
        <div className="grid grid-cols-3 gap-3">
          {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map(digit => (
            <button key={digit} type="button" className={key} onClick={() => press(digit)}>{digit}</button>
          ))}
          <button type="button" className={key} onClick={() => setPin(current => current.slice(0, -1))} aria-label="Delete"><Delete className="h-7 w-7" /></button>
          <button type="button" className={key} onClick={() => press("0")}>0</button>
          <button type="button" onClick={() => void submit()} disabled={pin.length < 4 || busy} aria-label="Enter"
            className="flex h-16 items-center justify-center rounded-3xl bg-primary text-primary-foreground active:bg-primary/90 disabled:opacity-40">
            {busy ? <Loader2 className="h-7 w-7 animate-spin" /> : <Check className="h-8 w-8" />}
          </button>
        </div>
      </div>
    </div>
  );
}
