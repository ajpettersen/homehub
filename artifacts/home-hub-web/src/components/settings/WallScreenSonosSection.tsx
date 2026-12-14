import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Loader2, Speaker, Unplug } from "lucide-react";
import { Button } from "@/components/ui/button";
import { SonosSpotifyCheck } from "./SonosSpotifyCheck";
import { SonosRelaySection } from "./SonosRelaySection";
import { connectionsChanged } from "@/lib/connectionHealth";

interface SonosConnection {
  appConfigured: boolean;
  redirectUri: string;
  canManage: boolean;
  connected: boolean;
  needsReconnect: boolean;
}

/** What /api/sonos/callback reports back in ?sonos=… */
const RESULTS: Record<string, { ok: boolean; text: string }> = {
  connected: { ok: true, text: "Sonos is connected. The wall screen's Music tab can now group rooms and play everywhere." },
  denied: { ok: false, text: "Sonos wasn't connected because the request was cancelled." },
  expired: { ok: false, text: "That took too long or was started somewhere else. Please try connecting again." },
  no_speakers: { ok: false, text: "That Sonos account doesn't have any speakers set up. Sign in with the account your speakers use." },
  failed: { ok: false, text: "Couldn't connect Sonos. Please try again." },
  busy: { ok: false, text: "Sonos is busy and asked HomeHub to slow down. Wait a few minutes before trying again. If Sonos was already connected, it still is." },
};

/** Settings → Music → Sonos speakers: connect the household's Sonos so the screen can group rooms and control them. */
export function WallScreenSonosSection() {
  const [connection, setConnection] = useState<SonosConnection | null>(null);
  const [busy, setBusy] = useState<"connect" | "disconnect" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result] = useState(() => {
    const value = new URLSearchParams(window.location.search).get("sonos");
    return value ? RESULTS[value] ?? RESULTS.failed : null;
  });

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/sonos/connection", { cache: "no-store" });
      if (!response.ok) throw new Error();
      setConnection(await response.json() as SonosConnection);
    } catch {
      setError("Couldn't check the Sonos connection.");
    }
  }, []);

  useEffect(() => {
    void load();
    // Tidy ?sonos=… out of the address bar so a reload doesn't repeat the message.
    if (new URLSearchParams(window.location.search).has("sonos")) {
      const url = new URL(window.location.href);
      url.searchParams.delete("sonos");
      window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    }
  }, [load]);

  const connect = async () => {
    setBusy("connect");
    setError(null);
    try {
      const response = await fetch("/api/sonos/connection/start", { method: "POST" });
      const body = await response.json().catch(() => null) as { url?: string; error?: string } | null;
      if (!response.ok || !body?.url) throw new Error(body?.error ?? "Couldn't start connecting Sonos.");
      window.location.assign(body.url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't start connecting Sonos.");
      setBusy(null);
    }
  };

  const disconnect = async () => {
    setBusy("disconnect");
    setError(null);
    try {
      const response = await fetch("/api/sonos/connection", { method: "DELETE" });
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: string } | null;
        throw new Error(body?.error ?? "Couldn't disconnect Sonos.");
      }
      await load();
      connectionsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't disconnect Sonos.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-4" data-testid="sonos-settings">
      <p className="text-sm text-muted-foreground">
        Lets the wall screen choose <em>where</em> music plays: which rooms play together, "play it everywhere",
        moving the music to another room, and each group's volume, by touch or by voice. Spotify still chooses what plays.
        HomeHub can only control playback and grouping; it can't change your Sonos settings.
      </p>

      {result && (
        <p role="status" className={`rounded-xl px-4 py-3 text-sm font-semibold ${result.ok ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400" : "bg-destructive/10 text-destructive"}`}>
          {result.text}
        </p>
      )}

      {connection === null && !error && <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />}

      {connection && !connection.appConfigured && (
        <div className="space-y-2 rounded-xl border border-border bg-muted/40 p-4 text-sm">
          <p className="font-semibold text-foreground">Sonos isn't set up for HomeHub yet.</p>
          <p className="text-muted-foreground">
            Create a Control integration at developer.sonos.com, then add <code>SONOS_CLIENT_ID</code> (the key) and{" "}
            <code>SONOS_CLIENT_SECRET</code> (the secret) in Railway. Give the integration's key this redirect URI, exactly:
          </p>
          <code className="block break-all rounded-lg bg-background px-3 py-2 text-xs" data-testid="sonos-redirect-uri">{connection.redirectUri}</code>
        </div>
      )}

      {connection?.appConfigured && (
        <>
          <p className={`text-sm ${connection.connected ? "text-foreground" : "text-muted-foreground"}`}>
            {connection.connected ? "Connected to your Sonos system." : "Not connected."}
          </p>
          {connection.needsReconnect && (
            <p className="flex items-start gap-2 rounded-xl bg-amber-500/10 px-4 py-3 text-sm font-semibold text-amber-800 dark:text-amber-300">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              Sonos stopped accepting HomeHub's access. Connect it again to bring the rooms back to the wall screen.
            </p>
          )}
          {connection.canManage ? (
            <div className="flex flex-wrap gap-2">
              <Button type="button" onClick={() => void connect()} disabled={busy !== null}>
                {busy === "connect" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Speaker className="mr-2 h-4 w-4" />}
                {connection.connected ? (connection.needsReconnect ? "Reconnect Sonos" : "Connect again") : "Connect Sonos"}
              </Button>
              {connection.connected && (
                <Button type="button" variant="outline" onClick={() => void disconnect()} disabled={busy !== null}>
                  {busy === "disconnect" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Unplug className="mr-2 h-4 w-4" />}
                  Disconnect
                </Button>
              )}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">A household administrator can connect or disconnect Sonos.</p>
          )}
          {/* Checked as soon as the card opens: which rooms can play Spotify, and the fix if one can't. */}
          {connection.connected && !connection.needsReconnect && connection.canManage && <SonosSpotifyCheck />}
          {connection.canManage && <SonosRelaySection />}
          <details className="text-xs text-muted-foreground">
            <summary className="cursor-pointer">Redirect URI for the Sonos integration</summary>
            <code className="mt-2 block break-all rounded-lg bg-muted px-3 py-2">{connection.redirectUri}</code>
          </details>
        </>
      )}

      {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
    </div>
  );
}
