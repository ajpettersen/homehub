import { useEffect, useState } from "react";
import { Check, Loader2, Moon, Sun, SunMoon, Clock3 } from "lucide-react";
import { KIOSK_THEME_CHOICES, type KioskDisplay, type KioskThemeMode } from "@/lib/kioskTheme";

const ICONS: Record<KioskThemeMode, typeof Sun> = { auto: SunMoon, light: Sun, dark: Moon, custom: Clock3 };

/**
 * Settings → Wall screen → Light & dark: when the wall screen switches to its
 * dark look. Automatic (sunset to sunrise) is what it always did.
 */
export function WallScreenDisplaySection() {
  const [saved, setSaved] = useState<KioskDisplay | null>(null);
  const [mode, setMode] = useState<KioskThemeMode>("auto");
  const [from, setFrom] = useState("19:00");
  const [until, setUntil] = useState("07:00");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/household/kiosk-display", { cache: "no-store" })
      .then(response => response.ok ? response.json() as Promise<KioskDisplay & { customDefaults: { darkFrom: string; darkUntil: string } }> : Promise.reject())
      .then(body => {
        if (cancelled) return;
        setSaved(body);
        setMode(body.themeMode);
        setFrom(body.darkFrom ?? body.customDefaults.darkFrom);
        setUntil(body.darkUntil ?? body.customDefaults.darkUntil);
      })
      .catch(() => { if (!cancelled) setMessage({ error: true, text: "Couldn't load this setting." }); });
    return () => { cancelled = true; };
  }, []);

  const save = async (next: KioskThemeMode, darkFrom = from, darkUntil = until) => {
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch("/api/household/kiosk-display", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ themeMode: next, darkFrom, darkUntil }),
      });
      const body = await response.json().catch(() => null) as (KioskDisplay & { error?: string }) | null;
      if (!response.ok || !body) throw new Error(body?.error ?? "Couldn't save that. Please try again.");
      setSaved(body);
      setMessage({ error: false, text: "Saved. The wall screen picks it up within a minute." });
    } catch (err) {
      setMode(saved?.themeMode ?? "auto");
      setMessage({ error: true, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  };

  const choose = (next: KioskThemeMode) => {
    if (busy) return;
    setMode(next);
    void save(next);
  };
  const timesChanged = mode === "custom" && (saved?.darkFrom !== from || saved?.darkUntil !== until);
  const timesValid = /^\d\d:\d\d$/.test(from) && /^\d\d:\d\d$/.test(until) && from !== until;

  if (!saved && !message) return <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>;
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">When the wall screen uses its dark look. The night clock (10 pm to 6 am) stays dark either way.</p>
      <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label="Wall screen light and dark">
        {KIOSK_THEME_CHOICES.map(choice => {
          const Icon = ICONS[choice.value];
          const active = mode === choice.value;
          return (
            <button
              key={choice.value}
              type="button"
              role="radio"
              aria-checked={active}
              disabled={busy}
              onClick={() => choose(choice.value)}
              className={`flex min-h-14 items-center gap-3 rounded-xl border px-4 py-3 text-left transition-colors disabled:opacity-70 ${active ? "border-primary/50 bg-primary/10" : "border-border bg-background hover:bg-muted"}`}
            >
              <Icon className={`h-5 w-5 shrink-0 ${active ? "text-primary" : "text-muted-foreground"}`} />
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-bold text-foreground">{choice.label}</span>
                <span className="block text-xs text-muted-foreground">{choice.description}</span>
              </span>
              {active && (busy ? <Loader2 className="h-4 w-4 animate-spin text-primary" /> : <Check className="h-4 w-4 text-primary" />)}
            </button>
          );
        })}
      </div>
      {mode === "custom" && (
        <form
          className="flex flex-wrap items-end gap-3 rounded-xl border border-border bg-muted/30 p-3"
          onSubmit={event => { event.preventDefault(); if (timesValid) void save("custom"); }}
        >
          <label className="space-y-1">
            <span className="block text-sm font-semibold">Dark from</span>
            <input type="time" value={from} onChange={event => setFrom(event.target.value)} className="h-11 rounded-lg border border-border bg-background px-3 text-base" />
          </label>
          <label className="space-y-1">
            <span className="block text-sm font-semibold">Light again at</span>
            <input type="time" value={until} onChange={event => setUntil(event.target.value)} className="h-11 rounded-lg border border-border bg-background px-3 text-base" />
          </label>
          <button
            type="submit"
            disabled={busy || !timesValid || !timesChanged}
            className="h-11 rounded-lg bg-primary px-4 text-sm font-bold text-primary-foreground disabled:opacity-50"
          >
            Save times
          </button>
          {!timesValid && <p className="w-full text-xs font-semibold text-destructive">Pick two different times.</p>}
        </form>
      )}
      {message && <p role={message.error ? "alert" : "status"} className={`text-sm font-semibold ${message.error ? "text-destructive" : "text-emerald-700 dark:text-emerald-400"}`}>{message.text}</p>}
    </div>
  );
}
