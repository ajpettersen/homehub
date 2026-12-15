import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";

/** The levels offered (the server accepts 1–30). */
const LEVELS: { level: number; label: string }[] = [
  { level: 3, label: "Very dim" },
  { level: 8, label: "Dim" },
  { level: 15, label: "Soft" },
  { level: 25, label: "Brighter" },
];

interface NightDim {
  enabled: boolean;
  level: number;
}

/**
 * Settings → Wall screen → Dim at night: the wall tablet turns its screen down (never off) while the night
 * clock is up, 10 pm to 6 am. Done by the wall screen app (version 11 and later). Saves straight away.
 */
export function WallScreenNightDimSection() {
  const [value, setValue] = useState<NightDim | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/household/kiosk-night-dim", { cache: "no-store" })
      .then(response => response.ok ? response.json() : Promise.reject())
      .then(body => {
        if (cancelled) return;
        const got = body as Partial<NightDim> | null;
        setValue({ enabled: got?.enabled !== false, level: typeof got?.level === "number" ? got.level : 8 });
      })
      .catch(() => { if (!cancelled) setMessage({ error: true, text: "Couldn't load this setting." }); });
    return () => { cancelled = true; };
  }, []);

  const save = async (next: NightDim) => {
    if (busy || !value) return;
    const before = value;
    setValue(next);
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch("/api/household/kiosk-night-dim", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(next),
      });
      const body = await response.json().catch(() => null) as (Partial<NightDim> & { error?: string }) | null;
      if (!response.ok || !body) throw new Error(body?.error ?? "Couldn't save that. Please try again.");
      setValue({ enabled: body.enabled !== false, level: typeof body.level === "number" ? body.level : next.level });
      setMessage({ error: false, text: "Saved. The wall screen picks it up within a minute." });
    } catch (err) {
      setValue(before);
      setMessage({ error: true, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  if (!value) {
    return message
      ? <p role="alert" className="text-sm font-semibold text-destructive">{message.text}</p>
      : <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>;
  }
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        From 10 PM to 6 AM the wall screen shows just the time. With this on, the tablet also turns its screen down
        (never off, so the wake name, timers and alarms still work). A tap brightens it for a couple of minutes, and a
        timer, alarm or reminder brings it to full brightness. Needs the wall screen app, version 11 or later.
      </p>
      <label className="flex items-center gap-3 text-sm font-semibold">
        <input type="checkbox" className="h-5 w-5 accent-primary" checked={value.enabled} disabled={busy}
          onChange={event => void save({ ...value, enabled: event.target.checked })} />
        Dim the screen at night
      </label>
      {value.enabled && (
        <fieldset className="space-y-2">
          <legend className="text-sm font-semibold">How dim</legend>
          <div className="flex flex-wrap gap-2" role="radiogroup">
            {LEVELS.map(choice => {
              const picked = value.level === choice.level;
              return (
                <button key={choice.level} type="button" role="radio" aria-checked={picked} disabled={busy}
                  onClick={() => { if (!picked) void save({ ...value, level: choice.level }); }}
                  className={`min-h-11 rounded-xl border px-4 py-2 text-sm font-semibold transition-colors ${picked ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card hover:bg-muted"}`}>
                  {choice.label} <span className={picked ? "opacity-80" : "text-muted-foreground"}>{choice.level}%</span>
                </button>
              );
            })}
          </div>
          {!LEVELS.some(choice => choice.level === value.level) && (
            <p className="text-xs text-muted-foreground">Now {value.level}%.</p>
          )}
        </fieldset>
      )}
      {message && (
        <p role={message.error ? "alert" : "status"} className={`text-sm ${message.error ? "font-semibold text-destructive" : "text-muted-foreground"}`}>{message.text}</p>
      )}
    </div>
  );
}
