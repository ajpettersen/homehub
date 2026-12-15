import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";

interface SchoolMorningSettings { enabled: boolean; startTime: string | null; startLeadMin: number | null }

function settingsFrom(value: unknown): SchoolMorningSettings {
  const found = value as Partial<SchoolMorningSettings> | null;
  return {
    enabled: found?.enabled !== false,
    startTime: typeof found?.startTime === "string" ? found.startTime : null,
    startLeadMin: typeof found?.startLeadMin === "number" ? found.startLeadMin : null,
  };
}

/** The choices: 15 minutes to 3 hours before the bus (the server takes any 5-minute step in that range). */
const LEADS = [15, 30, 45, 60, 75, 90, 105, 120, 150, 180];
const DEFAULT_LEAD = 60;
const leadLabel = (minutes: number) => minutes < 60 ? `${minutes} minutes`
  : minutes % 60 === 0 ? `${minutes / 60} hour${minutes === 60 ? "" : "s"}` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
const clock = (time: string) => { const [hour, minute] = time.split(":").map(Number); return `${hour % 12 || 12}:${String(minute).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`; };

/**
 * Settings → Wall screen → School morning: on school days the wall screen
 * swaps Home for one School morning screen (routines, breakfast and lunch,
 * weather now and at recess, a countdown to the bus). Starts a set number of
 * minutes before the first morning departure (default 60; owner's ask,
 * 2026-12-15), or at the kids' first Hatch wake-up if that's earlier. An older
 * clock-time start (startTime) is kept, and used only until minutes are picked.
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
        and lunch at school, the weather now and at recess, and a big countdown to the bus. It goes back to Home when the last
        morning bus leaves. Tapping Home leaves it for the day; a School morning tile on Home brings it back.
      </p>

      <label className="flex items-center gap-3 text-sm font-semibold">
        <input type="checkbox" className="h-5 w-5 accent-primary" checked={settings.enabled} disabled={busy}
          onChange={event => void save({ ...settings, enabled: event.target.checked })} />
        Show School morning on school days
      </label>

      <div className="space-y-2">
        <label htmlFor="school-morning-lead" className="block text-sm font-bold">Start before the bus</label>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          Start
          <select id="school-morning-lead" className="min-h-11 rounded-lg border border-border bg-background px-3 text-sm"
            value={settings.startLeadMin ?? (settings.startTime ? "" : DEFAULT_LEAD)} disabled={busy || !settings.enabled}
            onChange={event => { const minutes = Number(event.target.value); if (minutes) void save({ ...settings, startLeadMin: minutes }); }}>
            {settings.startLeadMin === null && settings.startTime && <option value="">at {clock(settings.startTime)}</option>}
            {[...new Set([...LEADS, ...(settings.startLeadMin ? [settings.startLeadMin] : [])])].sort((x, y) => x - y)
              .map(minutes => <option key={minutes} value={minutes}>{leadLabel(minutes)}</option>)}
          </select>
          before the bus
        </div>
        <p className="text-xs text-muted-foreground">
          Counted from the first morning departure (Calendar → Leaving for school). If a kid's Hatch wake-up comes earlier, it starts
          then. Without a morning departure there's no School morning.
          {settings.startLeadMin === null && settings.startTime && ` For now it starts at ${clock(settings.startTime)}, the older setting, until you pick a number of minutes.`}
        </p>
      </div>
      {busy && <Loader2 className="h-4 w-4 animate-spin text-primary" />}
      {message && <p role={message.error ? "alert" : "status"} className={`text-sm font-semibold ${message.error ? "text-destructive" : "text-emerald-700 dark:text-emerald-400"}`}>{message.text}</p>}
    </div>
  );
}
