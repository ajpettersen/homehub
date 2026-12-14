import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";

interface ColoringSettings { enabled: boolean; dailyLimit: number }

const LIMITS = [3, 5, 10, 15, 20, 30];

function settingsFrom(value: unknown): ColoringSettings {
  const found = value as Partial<ColoringSettings> | null;
  return {
    enabled: found?.enabled === true,
    dailyLimit: typeof found?.dailyLimit === "number" ? found.dailyLimit : 10,
  };
}

/**
 * Settings → Wall screen → Coloring pages: whether kids can make AI coloring
 * pages at the wall screen (Kids → Coloring, or "Homie, make a coloring page
 * of …") and how many a day. Off until turned on here. Each change saves
 * straight away.
 */
export function WallScreenColoringSection() {
  const [saved, setSaved] = useState<ColoringSettings | null>(null);
  const [settings, setSettings] = useState<ColoringSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/household/kiosk-coloring", { cache: "no-store" })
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

  const save = async (next: ColoringSettings) => {
    if (busy) return;
    setSettings(next);
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch("/api/household/kiosk-coloring", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(next),
      });
      const body = await response.json().catch(() => null) as (ColoringSettings & { error?: string }) | null;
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
  const chip = (active: boolean) => `min-h-11 rounded-lg border px-4 text-sm font-semibold transition-colors disabled:opacity-70 ${active ? "border-primary/50 bg-primary/10 text-foreground" : "border-border bg-background text-muted-foreground hover:bg-muted"}`;
  return (
    <div className="space-y-5">
      <p className="text-sm text-muted-foreground">
        Kids type or say what to draw ("a dragon playing hockey") in the wall screen's Kids → Coloring, or ask Homie for "a coloring
        page of…". HomeHub draws a black-and-white page and they print it on the home printer. Their words and every picture are
        checked first and the picture is asked to be friendly. The checks are made for grown-up content, so something like "a
        skeleton with a sword" can still be drawn. Each page costs about 1½ cents.
      </p>

      <label className="flex items-center gap-3 text-sm font-semibold">
        <input type="checkbox" className="h-5 w-5 accent-primary" checked={settings.enabled} disabled={busy}
          onChange={event => void save({ ...settings, enabled: event.target.checked })} />
        Let kids make coloring pages at the wall screen
      </label>

      <div className="space-y-2">
        <p className="text-sm font-bold">Pages a day</p>
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Coloring pages a day">
          {LIMITS.map(limit => (
            <button key={limit} type="button" role="radio" aria-checked={settings.dailyLimit === limit} disabled={busy}
              onClick={() => void save({ ...settings, dailyLimit: limit })} className={chip(settings.dailyLimit === limit)}>
              {limit}
            </button>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">After that, the screen says "More tomorrow!". Pages stay a day for printing again, then they're deleted.</p>
      </div>

      <p className="text-xs text-muted-foreground">
        Printing: the wall screen app sends the page to Android's printing. The tablet needs a printer on the same Wi-Fi and its
        print service on (Android Settings → Connected devices → Printing → Default Print Service).
      </p>
      {busy && <Loader2 className="h-4 w-4 animate-spin text-primary" />}
      {message && <p role={message.error ? "alert" : "status"} className={`text-sm font-semibold ${message.error ? "text-destructive" : "text-emerald-700 dark:text-emerald-400"}`}>{message.text}</p>}
    </div>
  );
}
