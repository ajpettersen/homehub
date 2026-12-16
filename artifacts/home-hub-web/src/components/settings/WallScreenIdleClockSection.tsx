import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";

/** Minutes the screen stays awake after the last touch (the server takes any whole number 1–120). */
const CHOICES = [5, 10, 15, 20, 30, 45, 60, 90, 120];
const DEFAULT_MINUTES = 15;
const label = (minutes: number) => minutes < 60 ? `${minutes} minutes` : minutes % 60 === 0 ? `${minutes / 60} hour${minutes === 60 ? "" : "s"}` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;

/**
 * Settings → Wall screen → Resting clock (owner, 2026-12-16): outside school mornings and the night clock's
 * hours, the wall screen rests on a big clock with the date and the weather. A touch wakes it; it goes back to
 * the clock this long after the last touch. Timers, reminders, pop-ups and the bus countdown wake it on their
 * own. Saves straight away.
 */
export function WallScreenIdleClockSection() {
  const [minutes, setMinutes] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/household/kiosk-idle-clock", { cache: "no-store" })
      .then(response => response.ok ? response.json() : Promise.reject())
      .then((body: { awakeMinutes?: number }) => { if (!cancelled) setMinutes(typeof body.awakeMinutes === "number" ? body.awakeMinutes : DEFAULT_MINUTES); })
      .catch(() => { if (!cancelled) setMessage({ error: true, text: "Couldn't load the resting clock." }); });
    return () => { cancelled = true; };
  }, []);

  const save = async (next: number) => {
    const before = minutes;
    setMinutes(next);
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch("/api/household/kiosk-idle-clock", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ awakeMinutes: next }),
      });
      const body = await response.json().catch(() => null) as { error?: string } | null;
      if (!response.ok) throw new Error(body?.error ?? "Couldn't save that.");
      setMessage({ error: false, text: "Saved. The wall screen picks it up within a minute." });
    } catch (err) {
      setMinutes(before);
      setMessage({ error: true, text: err instanceof Error ? err.message : "Couldn't save that." });
    } finally {
      setBusy(false);
    }
  };

  if (minutes === null) {
    return message
      ? <p role="alert" className="text-sm font-semibold text-destructive">{message.text}</p>
      : <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>;
  }
  const choices = CHOICES.includes(minutes) ? CHOICES : [...CHOICES, minutes].sort((a, b) => a - b);
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        When no routine is running, the wall screen rests on a big clock with the date and the weather. A touch wakes
        it. Timers, reminders, pop-ups and the bus countdown wake it on their own. At night the dim night clock takes
        over, and on school mornings the School morning screen stays up.
      </p>
      <div className="space-y-2">
        <label htmlFor="idle-clock-minutes" className="block text-sm font-bold">Back to the clock after no one has touched it for</label>
        <div className="flex items-center gap-3">
          <select id="idle-clock-minutes" value={minutes} disabled={busy} onChange={event => void save(Number(event.target.value))}
            className="h-11 rounded-lg border border-border bg-background px-3 text-sm">
            {choices.map(choice => <option key={choice} value={choice}>{label(choice)}</option>)}
          </select>
          {busy && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />}
        </div>
        <p className="text-xs text-muted-foreground">A picture frame set to come up after no one touches the screen takes the clock's place.</p>
      </div>
      {message && <p role={message.error ? "alert" : "status"} className={`text-sm font-semibold ${message.error ? "text-destructive" : "text-emerald-700 dark:text-emerald-400"}`}>{message.text}</p>}
    </div>
  );
}
