import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Loader2, Music, Unplug } from "lucide-react";
import { Button } from "@/components/ui/button";
import { connectionsChanged } from "@/lib/connectionHealth";

interface SpotifyConnection {
  appConfigured: boolean;
  redirectUri: string;
  canManage: boolean;
  connected: boolean;
  connectedAs: string | null;
  needsReconnect: boolean;
  /** Connected before "Play on this computer" existed; the wall screen still works. */
  playerNeedsReconnect?: boolean;
}

/** What /api/spotify/callback reports back in ?spotify=… */
const RESULTS: Record<string, { ok: boolean; text: string }> = {
  connected: { ok: true, text: "Spotify is connected. The wall screen's Music tab can now play on your speakers." },
  denied: { ok: false, text: "Spotify wasn't connected because the request was cancelled." },
  expired: { ok: false, text: "That took too long or was started somewhere else. Please try connecting again." },
  not_allowed: { ok: false, text: "Spotify didn't let that account in. While the Spotify app is in development mode, add this account's email under User Management in the Spotify developer dashboard, then try again." },
  failed: { ok: false, text: "Couldn't connect Spotify. Please try again." },
};

/** True when Settings was just opened by Spotify's redirect, so the Music section can start open. */
export function cameBackFromSpotify(): boolean {
  return new URLSearchParams(window.location.search).has("spotify");
}

/** Settings → Music → Spotify: connect the household's Spotify so the screen can work its speakers. */
export function WallScreenSpotifySection() {
  const [connection, setConnection] = useState<SpotifyConnection | null>(null);
  const [busy, setBusy] = useState<"connect" | "disconnect" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result] = useState(() => {
    const value = new URLSearchParams(window.location.search).get("spotify");
    return value ? RESULTS[value] ?? RESULTS.failed : null;
  });

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/spotify/connection", { cache: "no-store" });
      if (!response.ok) throw new Error();
      setConnection(await response.json() as SpotifyConnection);
    } catch {
      setError("Couldn't check the Spotify connection.");
    }
  }, []);

  useEffect(() => {
    void load();
    // Tidy ?spotify=… out of the address bar so a reload doesn't repeat the message.
    if (cameBackFromSpotify()) {
      const url = new URL(window.location.href);
      url.searchParams.delete("spotify");
      window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    }
  }, [load]);

  const connect = async () => {
    setBusy("connect");
    setError(null);
    try {
      const response = await fetch("/api/spotify/connection/start", { method: "POST" });
      const body = await response.json().catch(() => null) as { url?: string; error?: string } | null;
      if (!response.ok || !body?.url) throw new Error(body?.error ?? "Couldn't start connecting Spotify.");
      window.location.assign(body.url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't start connecting Spotify.");
      setBusy(null);
    }
  };

  const disconnect = async () => {
    setBusy("disconnect");
    setError(null);
    try {
      const response = await fetch("/api/spotify/connection", { method: "DELETE" });
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: string } | null;
        throw new Error(body?.error ?? "Couldn't disconnect Spotify.");
      }
      await load();
      connectionsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't disconnect Spotify.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-4">
      <div>
        <p className="text-sm text-muted-foreground">
          Lets the wall screen's Music tab show what's playing and control your speakers (Spotify Connect):
          play, pause, skip, volume, which speaker, your playlists, and searching for anything on Spotify. The music plays on your speakers, not the screen.
          Controlling playback needs Spotify Premium.
        </p>
        <p className="mt-2 text-sm text-muted-foreground">
          Parents can also play music through a computer's own speakers from the music player in HomeHub's sidebar.
          That works in a desktop browser, not on phones or tablets.
        </p>
      </div>

      {result && (
        <p role="status" className={`rounded-xl px-4 py-3 text-sm font-semibold ${result.ok ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400" : "bg-destructive/10 text-destructive"}`}>
          {result.text}
        </p>
      )}

      {connection === null && !error && <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />}

      {connection && !connection.appConfigured && (
        <div className="space-y-2 rounded-xl border border-border bg-muted/40 p-4 text-sm">
          <p className="font-semibold text-foreground">Spotify isn't set up for HomeHub yet.</p>
          <p className="text-muted-foreground">
            Create an app at developer.spotify.com, then add <code>SPOTIFY_CLIENT_ID</code> and <code>SPOTIFY_CLIENT_SECRET</code> in
            Railway. Give the Spotify app this redirect URI, exactly:
          </p>
          <code className="block break-all rounded-lg bg-background px-3 py-2 text-xs">{connection.redirectUri}</code>
        </div>
      )}

      {connection?.appConfigured && (
        <>
          {connection.connected ? (
            <p className="text-sm text-foreground">
              Connected as <strong>{connection.connectedAs}</strong>.
            </p>
          ) : (
            <p className="text-sm text-muted-foreground">Not connected.</p>
          )}
          {connection.needsReconnect && (
            <p className="flex items-start gap-2 rounded-xl bg-amber-500/10 px-4 py-3 text-sm font-semibold text-amber-800 dark:text-amber-300">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              Spotify stopped accepting HomeHub's access. Connect it again to bring music back to the wall screen.
            </p>
          )}
          {connection.connected && !connection.needsReconnect && connection.playerNeedsReconnect && (
            <p className="flex items-start gap-2 rounded-xl bg-sky-500/10 px-4 py-3 text-sm font-semibold text-sky-800 dark:text-sky-300" data-testid="spotify-player-reconnect">
              <Music className="mt-0.5 h-4 w-4 shrink-0" />
              Reconnect Spotify to play on this computer. The wall screen keeps working while you do.
            </p>
          )}
          {connection.canManage ? (
            <div className="flex flex-wrap gap-2">
              <Button type="button" onClick={() => void connect()} disabled={busy !== null}>
                {busy === "connect" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Music className="mr-2 h-4 w-4" />}
                {connection.connected ? (connection.needsReconnect || connection.playerNeedsReconnect ? "Reconnect Spotify" : "Connect a different account") : "Connect Spotify"}
              </Button>
              {connection.connected && (
                <Button type="button" variant="outline" onClick={() => void disconnect()} disabled={busy !== null}>
                  {busy === "disconnect" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Unplug className="mr-2 h-4 w-4" />}
                  Disconnect
                </Button>
              )}
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">A household administrator can connect or disconnect Spotify.</p>
          )}
        </>
      )}

      {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
    </div>
  );
}
