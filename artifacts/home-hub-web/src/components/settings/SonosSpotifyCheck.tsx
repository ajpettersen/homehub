import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, CheckCircle2, Loader2, RefreshCw, Route } from "lucide-react";
import { Button } from "@/components/ui/button";

type Reach = "ready" | "through_room" | "not_set_up";
interface CheckResult {
  spotify: { account: string | null; problem: string | null };
  diagnosis: {
    rooms: Array<{ room: string; reach: Reach; through: string | null }>;
    cause: "none" | "not_added" | "other_account" | "not_used" | "unknown";
    summary: string | null;
    steps: string[];
  };
}

/**
 * Settings → Music → Sonos speakers: whether each Sonos room can play the
 * household's Spotify, checked as soon as the card opens (GET /api/sonos/check,
 * read-only), with the likely cause in one sentence and the one-time fix.
 */
export function SonosSpotifyCheck() {
  const [result, setResult] = useState<CheckResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const check = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const response = await fetch("/api/sonos/check", { cache: "no-store" });
      const body = await response.json().catch(() => null) as (CheckResult & { error?: string }) | null;
      if (!response.ok || !body?.diagnosis) throw new Error(body?.error ?? "Couldn't check the speakers.");
      setResult(body);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't check the speakers.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void check(); }, [check]);

  const diagnosis = result?.diagnosis;
  const allReady = diagnosis && diagnosis.rooms.length > 0 && diagnosis.cause === "none";
  return (
    <div className="space-y-3 rounded-xl border border-border p-4 [overflow-wrap:anywhere]" data-testid="sonos-spotify-check">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm font-semibold">Spotify on your Sonos rooms</p>
        <Button type="button" variant="outline" size="sm" onClick={() => void check()} disabled={loading}>
          {loading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <RefreshCw className="mr-2 h-4 w-4" />}
          Check again
        </Button>
      </div>
      {result && (
        <p className="text-sm text-muted-foreground">
          HomeHub's Spotify account: <span className="font-semibold text-foreground">{result.spotify.account ?? (result.spotify.problem === "not_set_up" ? "not connected" : "unknown")}</span>
        </p>
      )}
      {diagnosis && diagnosis.rooms.length > 0 && (
        <ul className="space-y-1.5">
          {diagnosis.rooms.map(room => (
            <li key={room.room} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm">
              {room.reach === "ready" ? <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                : room.reach === "through_room" ? <Route className="h-4 w-4 shrink-0 text-sky-600" />
                : <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />}
              <span className="min-w-[6rem] flex-1 truncate font-medium">{room.room}</span>
              <span className="min-w-0 text-xs text-muted-foreground">
                {room.reach === "ready" ? "Ready" : room.reach === "through_room" ? `Plays through ${room.through}` : "Not set up for Spotify yet"}
              </span>
            </li>
          ))}
        </ul>
      )}
      {allReady && <p className="text-sm text-emerald-700 dark:text-emerald-400">Every room can play Spotify from the wall screen.</p>}
      {diagnosis?.summary && <p className="text-sm font-medium">{diagnosis.summary}</p>}
      {diagnosis && diagnosis.steps.length > 0 && (
        <div className="space-y-2 rounded-lg bg-muted/50 p-3">
          <p className="text-sm font-semibold">Fix it once</p>
          <ol className="list-decimal space-y-1.5 pl-5 text-sm">
            {diagnosis.steps.map(step => <li key={step}>{step}</li>)}
          </ol>
        </div>
      )}
      {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
    </div>
  );
}
