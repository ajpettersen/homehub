import { useEffect, useState } from "react";
import { Loader2 } from "lucide-react";
import { Switch } from "@/components/ui/switch";

/**
 * Settings → Music → Music search & explicit songs: whether music search and
 * playback (wall screen, sidebar player and voice) may include songs Spotify
 * marks explicit. Off by default.
 */
export function WallScreenMusicSettings() {
  const [allowExplicit, setAllowExplicit] = useState<boolean | null>(null);
  const [limits, setLimits] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const response = await fetch("/api/household/kiosk-music", { cache: "no-store" });
        if (!response.ok) throw new Error();
        const body = await response.json() as { allowExplicit: boolean; explicitLimits?: string };
        if (cancelled) return;
        setAllowExplicit(body.allowExplicit);
        setLimits(body.explicitLimits ?? null);
      } catch {
        if (!cancelled) setError("Couldn't load the music settings.");
      }
    })();
    return () => { cancelled = true; };
  }, []);

  const change = async (value: boolean) => {
    const before = allowExplicit;
    setAllowExplicit(value);
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/household/kiosk-music", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ allowExplicit: value }),
      });
      if (!response.ok) throw new Error();
    } catch {
      setAllowExplicit(before);
      setError("Couldn't save that. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        The wall screen, the sidebar player and voice can search all of Spotify and play any song, artist, album or playlist.
      </p>
      {allowExplicit === null && !error
        ? <p className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</p>
        : allowExplicit !== null && (
          <label className="flex items-start gap-4 rounded-xl border border-border p-4">
            <span className="flex-1 space-y-1">
              <span className="block text-sm font-semibold">Allow explicit music</span>
              <span className="block text-xs text-muted-foreground">
                {allowExplicit
                  ? "On: search shows songs Spotify marks explicit, and albums, artists and playlists play in full."
                  : "Off: kid-safe. Songs Spotify marks explicit are hidden."}
              </span>
            </span>
            <Switch
              checked={allowExplicit}
              disabled={busy}
              aria-label="Allow explicit music"
              onCheckedChange={value => void change(value)}
            />
          </label>
        )}
      {allowExplicit === false && limits && <p className="text-xs text-muted-foreground" data-testid="explicit-limits">{limits}</p>}
      {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
    </div>
  );
}
