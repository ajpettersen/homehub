import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";

/**
 * Settings → Wall screen → Snow and rain: one switch for the soft snow or
 * rain that falls behind Home's cards while it's snowing or raining now.
 * Saves straight away.
 */
export function WallScreenWeatherEffectsSection() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/household/kiosk-weather-effects", { cache: "no-store" })
      .then(response => response.ok ? response.json() : Promise.reject())
      .then(body => { if (!cancelled) setEnabled((body as { enabled?: unknown } | null)?.enabled !== false); })
      .catch(() => { if (!cancelled) setMessage({ error: true, text: "Couldn't load this setting." }); });
    return () => { cancelled = true; };
  }, []);

  const save = async (next: boolean) => {
    if (busy || enabled === null) return;
    const before = enabled;
    setEnabled(next);
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch("/api/household/kiosk-weather-effects", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: next }),
      });
      const body = await response.json().catch(() => null) as { enabled?: boolean; error?: string } | null;
      if (!response.ok || !body) throw new Error(body?.error ?? "Couldn't save that. Please try again.");
      setEnabled(body.enabled !== false);
      setMessage({ error: false, text: "Saved. The wall screen picks it up within a minute." });
    } catch (err) {
      setEnabled(before);
      setMessage({ error: true, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  if (enabled === null) {
    return message
      ? <p role="alert" className="text-sm font-semibold text-destructive">{message.text}</p>
      : <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>;
  }
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        While it's snowing or raining at home right now, a few soft flakes or thin streaks fall behind the cards on the wall
        screen's Home. They stop when the tablet is warm and under the night clock, there are fewer in dark mode, and screens set to reduce motion never show them.
      </p>
      <label className="flex items-center gap-3 text-sm font-semibold">
        <input type="checkbox" className="h-5 w-5 accent-primary" checked={enabled} disabled={busy}
          onChange={event => void save(event.target.checked)} />
        Show falling snow and rain
      </label>
      {message && (
        <p role={message.error ? "alert" : "status"} className={`text-sm ${message.error ? "font-semibold text-destructive" : "text-muted-foreground"}`}>{message.text}</p>
      )}
    </div>
  );
}
