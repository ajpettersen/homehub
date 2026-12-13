import { useEffect, useState } from "react";
import { KeyRound, Loader2 } from "lucide-react";

/**
 * Settings → Wall screen → Exit PIN. With a PIN set, the wall screen shows a
 * small "Exit" button that asks for it before going to HomeHub's home page.
 * The PIN is only ever sent to the server, which keeps a hash of it.
 */
export function WallScreenExitPinSection() {
  const [isSet, setIsSet] = useState<boolean | null>(null);
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/household/kiosk-exit-pin", { cache: "no-store" })
      .then(response => response.ok ? response.json() as Promise<{ set: boolean }> : Promise.reject())
      .then(body => { if (!cancelled) setIsSet(body.set); })
      .catch(() => { if (!cancelled) setMessage({ error: true, text: "Couldn't load the exit PIN setting." }); });
    return () => { cancelled = true; };
  }, []);

  const save = async (remove: boolean) => {
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch("/api/household/kiosk-exit-pin", remove
        ? { method: "DELETE" }
        : { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pin }) });
      const body = await response.json().catch(() => null) as { set?: boolean; error?: string } | null;
      if (!response.ok || typeof body?.set !== "boolean") throw new Error(body?.error ?? "Couldn't save that. Please try again.");
      setIsSet(body.set);
      setPin("");
      setMessage({ error: false, text: remove ? "Exit PIN removed." : "Exit PIN saved. The wall screen picks it up within a minute." });
    } catch (err) {
      setMessage({ error: true, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const valid = /^\d{4,8}$/.test(pin);
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        To leave the wall screen, hold the clock for a second. With a PIN set, it asks for the PIN before going to HomeHub's home page, so
        the kids can't leave the wall screen. HomeHub still asks for a password after that. To lock the tablet itself, also
        set Fully Kiosk's own Kiosk Mode PIN on the tablet.
      </p>
      {isSet === null && !message ? (
        <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>
      ) : isSet !== null && (
        <form
          className="flex flex-wrap items-end gap-3"
          onSubmit={event => { event.preventDefault(); if (valid) void save(false); }}
        >
          <label className="space-y-1">
            <span className="block text-sm font-semibold">{isSet ? "New PIN" : "PIN"}</span>
            <input
              type="password"
              inputMode="numeric"
              autoComplete="new-password"
              maxLength={8}
              value={pin}
              onChange={event => setPin(event.target.value.replace(/\D/g, ""))}
              placeholder="4 to 8 digits"
              className="h-11 w-40 rounded-xl border border-input bg-background px-3 text-lg tracking-[0.3em] placeholder:text-sm placeholder:tracking-normal"
            />
          </label>
          <button
            type="submit"
            disabled={!valid || busy}
            className="flex h-11 items-center gap-2 rounded-xl bg-primary px-5 text-sm font-bold text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
          >
            {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <KeyRound className="h-4 w-4" />}
            {isSet ? "Change PIN" : "Set PIN"}
          </button>
          {isSet && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void save(true)}
              className="h-11 rounded-xl border border-border px-4 text-sm font-semibold hover:bg-muted disabled:opacity-50"
            >
              Remove PIN
            </button>
          )}
        </form>
      )}
      {isSet !== null && <p className="text-sm font-semibold">{isSet ? "An exit PIN is set." : "No exit PIN yet: holding the clock only leaves the wall screen on computers signed in to HomeHub."}</p>}
      {message && <p role={message.error ? "alert" : "status"} className={`text-sm font-semibold ${message.error ? "text-destructive" : "text-emerald-600"}`}>{message.text}</p>}
    </div>
  );
}
