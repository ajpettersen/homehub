import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";

interface SchoolMorningSettings { enabled: boolean; startTime: string | null }

function settingsFrom(value: unknown): SchoolMorningSettings {
  const found = value as Partial<SchoolMorningSettings> | null;
  return {
    enabled: found?.enabled !== false,
    startTime: typeof found?.startTime === "string" ? found.startTime : null,
  };
}

/**
 * Settings → Wall screen → School morning: on school days the wall screen
 * swaps Home for one School morning screen (routines, breakfast and lunch,
 * weather now and at recess, a countdown to the bus). Starts with the kids'
 * first Hatch wake-up, else the time set here, else an hour before the bus.
 * Each change saves straight away.
 */
export function WallScreenSchoolMorningSection() {
  const [saved, setSaved] = useState<SchoolMorningSettings | null>(null);
  const [settings, setSettings] = useState<SchoolMorningSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/household/kiosk-school-morning", { cache: "no-store" })
      .then(response => response.ok ? response.json() : Promise.reject())
      .then(body => {
        if (cancelled) return;
        const found = settingsFrom(body);
        setSaved(found);
        setSettings(found);
      })
      .catch(() => { if (!cancelled) setMessage({ error: true, text: "Couldn't load this setting." }); });
    return () => { cancelled = true; };
  }, []);

  const save = async (next: SchoolMorningSettings) => {
    if (busy) return;
    setSettings(next);
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch("/api/household/kiosk-school-morning", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(next),
      });
      const body = await response.json().catch(() => null) as (SchoolMorningSettings & { error?: string }) | null;
      if (!response.ok || !body) throw new Error(body?.error ?? "Couldn't save that. Please try again.");
      const found = settingsFrom(body);
      setSaved(found);
      setSettings(found);
      setMessage({ error: false, text: "Saved. The wall screen picks it up within a minute." });
    } catch (err) {
      setSettings(saved);
      setMessage({ error: true, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  if (!settings) {
    return message
      ? <p role="alert" className="text-sm font-semibold text-destructive">{message.text}</p>
      : <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>;
  }
  return (
    <div className="space-y-5">
      <p className="text-sm text-muted-foreground">
        On school days the wall screen swaps Home for one School morning screen: each kid's morning routine to tick off, breakfast
        and lunch at school, the weather now and at recess, and a big countdown to the bus. It starts when the first kid's Hatch
        wakes them, and goes back to Home 10 minutes after the bus (10:00 at the latest). Tapping Home leaves it for the day; a
        School morning tile on Home brings it back.
      </p>

      <label className="flex items-center gap-3 text-sm font-semibold">
        <input type="checkbox" className="h-5 w-5 accent-primary" checked={settings.enabled} disabled={busy}
          onChange={event => void save({ ...settings, enabled: event.target.checked })} />
        Show School morning on school days
      </label>

      <div className="space-y-2">
        <label htmlFor="school-morning-start" className="block text-sm font-bold">Start time without a Hatch wake-up</label>
        <div className="flex flex-wrap items-center gap-3">
          <input id="school-morning-start" type="time" className="min-h-11 rounded-lg border border-border bg-background px-3 text-sm"
            value={settings.startTime ?? ""} disabled={busy || !settings.enabled}
            onChange={event => void save({ ...settings, startTime: event.target.value || null })} />
          {settings.startTime && (
            <button type="button" disabled={busy || !settings.enabled} onClick={() => void save({ ...settings, startTime: null })}
              className="min-h-11 rounded-lg border border-border px-4 text-sm font-semibold text-muted-foreground hover:bg-muted disabled:opacity-70">
              Clear
            </button>
          )}
        </div>
        <p className="text-xs text-muted-foreground">
          Used when Hatch isn't connected or no Hatch Rest has a wake-up today. Empty: an hour before the first morning departure
          (Leaving &amp; countdowns). Without a morning departure there's no School morning.
        </p>
      </div>
      {busy && <Loader2 className="h-4 w-4 animate-spin text-primary" />}
      {message && <p role={message.error ? "alert" : "status"} className={`text-sm font-semibold ${message.error ? "text-destructive" : "text-emerald-700 dark:text-emerald-400"}`}>{message.text}</p>}
    </div>
  );
}
