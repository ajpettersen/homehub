import { useCallback, useEffect, useState } from "react";
import { Download, Loader2, Plus, RefreshCw, Smartphone, Trash2, Wifi, WifiOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { connectionsChanged } from "@/lib/connectionHealth";

interface Relay { id: number; name: string; paired: boolean; connected: boolean; lastSeenAt: string | null; createdAt: string }
interface RelayState { relays: Relay[]; rooms: string[] }
interface Code { id: number; code: string; expiresAt: string }

/** Where the signed wall screen app is published (a GitHub release the owner chose to publish). */
export const WALL_APP_DOWNLOAD = "https://github.com/ajpettersen/homehub/releases/latest/download/homehub-wall-screen.apk";

/**
 * Settings → Music → Sonos speakers → Sonos relay: the wall screen app (Android) plays
 * Spotify on the Sonos rooms over the home Wi-Fi, so an idle room starts with
 * no phone. A parent makes a pairing code here and types it into the app once.
 */
export function SonosRelaySection() {
  const [state, setState] = useState<RelayState | null>(null);
  const [code, setCode] = useState<Code | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/sonos-relay", { cache: "no-store" });
      const body = await response.json().catch(() => null) as (RelayState & { error?: string }) | null;
      if (!response.ok || !body?.relays) throw new Error(body?.error ?? "Couldn't load the Sonos relay.");
      setState(body);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't load the Sonos relay.");
    }
  }, []);

  useEffect(() => { void load(); }, [load]);
  // While a code is showing, look every few seconds for the app to pair.
  useEffect(() => {
    if (!code) return;
    const timer = window.setInterval(() => { void load(); }, 4_000);
    return () => window.clearInterval(timer);
  }, [code, load]);
  useEffect(() => {
    if (code && state?.relays.some(relay => relay.id === code.id && relay.paired && relay.connected)) setCode(null);
  }, [code, state]);

  const makeCode = async (relayId?: number) => {
    setBusy(relayId === undefined ? "new" : `code-${relayId}`);
    setError(null);
    try {
      const response = await fetch("/api/sonos-relay", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(relayId === undefined ? { name: "Wall screen" } : { relayId }),
      });
      const body = await response.json().catch(() => null) as (Code & { error?: string }) | null;
      if (!response.ok || !body?.code) throw new Error(body?.error ?? "Couldn't make a pairing code.");
      setCode(body);
      await load();
      connectionsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't make a pairing code.");
    } finally {
      setBusy(null);
    }
  };

  const remove = async (relay: Relay) => {
    if (!window.confirm(`Remove ${relay.name}? It stops playing music on the Sonos rooms until it's paired again.`)) return;
    setBusy(`remove-${relay.id}`);
    setError(null);
    try {
      const response = await fetch(`/api/sonos-relay/${relay.id}`, { method: "DELETE" });
      if (!response.ok) throw new Error("Couldn't remove it.");
      if (code?.id === relay.id) setCode(null);
      await load();
      connectionsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't remove it.");
    } finally {
      setBusy(null);
    }
  };

  const relays = state?.relays ?? [];
  return (
    <div className="space-y-3 rounded-xl border border-border p-4 [overflow-wrap:anywhere]" data-testid="sonos-relay">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm font-semibold">Sonos relay (the wall screen app)</p>
        <Button type="button" variant="ghost" size="sm" onClick={() => void load()} aria-label="Refresh">
          <RefreshCw className="h-4 w-4" />
        </Button>
      </div>
      <p className="text-sm text-muted-foreground">
        The HomeHub wall screen app plays Spotify on your Sonos rooms over the home Wi-Fi, so "play it in the Sport Court"
        works even when no phone has used the room. It can only play, pause, skip, group and set the volume.
      </p>
      {state && state.rooms.length > 0 && (
        <p className="text-sm">Rooms it can reach: <span className="font-medium">{state.rooms.join(", ")}</span></p>
      )}

      {relays.length > 0 && (
        <ul className="space-y-2">
          {relays.map(relay => (
            <li key={relay.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg bg-muted/40 px-3 py-2 text-sm">
              {relay.connected ? <Wifi className="h-4 w-4 shrink-0 text-emerald-600" /> : <WifiOff className="h-4 w-4 shrink-0 text-muted-foreground" />}
              <span className="min-w-[8rem] flex-1">
                <span className="font-medium">{relay.name}</span>
                <span className="block text-xs text-muted-foreground">
                  {!relay.paired ? "Waiting for the app to pair" : relay.connected ? "Connected" : relay.lastSeenAt ? `Offline since ${new Date(relay.lastSeenAt).toLocaleString()}` : "Offline"}
                </span>
              </span>
              <Button type="button" variant="outline" size="sm" onClick={() => void makeCode(relay.id)} disabled={busy !== null}>
                {busy === `code-${relay.id}` ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                New code
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => void remove(relay)} disabled={busy !== null} aria-label={`Remove ${relay.name}`}>
                {busy === `remove-${relay.id}` ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
              </Button>
            </li>
          ))}
        </ul>
      )}

      {code && (
        <div className="space-y-2 rounded-lg border-2 border-primary/40 bg-primary/5 p-4" role="status">
          <p className="text-sm font-semibold">Type this code into the wall screen app</p>
          <p className="font-mono text-3xl font-bold tracking-[0.2em]" data-testid="sonos-relay-code">{code.code}</p>
          <p className="text-xs text-muted-foreground">
            Works once, until {new Date(code.expiresAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}. This card updates when the app has paired.
          </p>
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        {relays.length === 0 && (
          <Button type="button" onClick={() => void makeCode()} disabled={busy !== null}>
            {busy === "new" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Plus className="mr-2 h-4 w-4" />}
            Pair the wall screen app
          </Button>
        )}
        {relays.length > 0 && relays.length < 3 && (
          <Button type="button" variant="outline" onClick={() => void makeCode()} disabled={busy !== null}>
            {busy === "new" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Smartphone className="mr-2 h-4 w-4" />}
            Pair another tablet
          </Button>
        )}
        <Button type="button" variant="ghost" asChild>
          <a href={WALL_APP_DOWNLOAD} rel="noreferrer"><Download className="mr-2 h-4 w-4" />Get the app (open on the tablet)</a>
        </Button>
      </div>
      {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
    </div>
  );
}
