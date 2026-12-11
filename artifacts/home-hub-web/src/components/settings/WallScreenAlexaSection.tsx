import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, ExternalLink, Loader2, Speaker, Unplug } from "lucide-react";
import { Button } from "@/components/ui/button";

interface AlexaConnection {
  canManage: boolean;
  connected: boolean;
  needsReconnect: boolean;
  echos: Array<{ name: string; group: boolean }>;
  problem: string | null;
}

/**
 * Settings → Wall Screen: connect Amazon Alexa so the wall screen can play
 * music on the household's Echos. The parent signs in on Amazon's own page in
 * their own browser tab and pastes back the address it ends on; HomeHub never
 * sees the Amazon password.
 */
export function WallScreenAlexaSection() {
  const [connection, setConnection] = useState<AlexaConnection | null>(null);
  const [busy, setBusy] = useState<"start" | "finish" | "disconnect" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  const [address, setAddress] = useState("");

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/alexa/connection", { cache: "no-store" });
      if (!response.ok) throw new Error();
      setConnection(await response.json() as AlexaConnection);
    } catch {
      setError("Couldn't check the Alexa connection.");
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const start = async () => {
    setBusy("start");
    setError(null);
    setDone(null);
    // Open the tab now (inside the tap), then point it at Amazon, so pop-up blockers allow it.
    const tab = window.open("", "_blank");
    try {
      const response = await fetch("/api/alexa/connection/start", { method: "POST" });
      const body = await response.json().catch(() => null) as { url?: string; error?: string } | null;
      if (!response.ok || !body?.url) throw new Error(body?.error ?? "Couldn't start connecting Alexa.");
      if (tab) {
        tab.opener = null;
        tab.location.href = body.url;
      } else {
        window.open(body.url, "_blank", "noopener");
      }
      setSigningIn(true);
      setAddress("");
    } catch (err) {
      tab?.close();
      setError(err instanceof Error ? err.message : "Couldn't start connecting Alexa.");
    } finally {
      setBusy(null);
    }
  };

  const finish = async () => {
    setBusy("finish");
    setError(null);
    try {
      const response = await fetch("/api/alexa/connection/finish", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address: address.trim() }),
      });
      const body = await response.json().catch(() => null) as { ok?: boolean; error?: string } | null;
      if (!response.ok || !body?.ok) throw new Error(body?.error ?? "Couldn't connect Alexa.");
      setSigningIn(false);
      setAddress("");
      setDone("Alexa is connected. Say \"play … in the kitchen\" on the wall screen, or pick an Echo in the Music tab.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't connect Alexa.");
    } finally {
      setBusy(null);
    }
  };

  const disconnect = async () => {
    setBusy("disconnect");
    setError(null);
    setDone(null);
    try {
      const response = await fetch("/api/alexa/connection", { method: "DELETE" });
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: string } | null;
        throw new Error(body?.error ?? "Couldn't disconnect Alexa.");
      }
      setDone("Alexa is disconnected. To remove HomeHub from your Amazon account too, delete \"HomeHub\" under Amazon → Manage Your Content and Devices → Devices.");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't disconnect Alexa.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-4" data-testid="alexa-settings">
      <p className="text-sm text-muted-foreground">
        Lets the wall screen play Spotify on your Echos ("play Hailey's playlist in the kitchen"), pause, skip and change
        their volume. HomeHub can only do those things, nothing else Alexa can (no shopping, lists, smart home or announcements).
        It works the way the Alexa app does, not through an official Amazon service, so Amazon could change something that stops it.
      </p>

      {done && <p role="status" className="rounded-xl bg-emerald-500/10 px-4 py-3 text-sm font-semibold text-emerald-700 dark:text-emerald-400">{done}</p>}
      {error && <p role="alert" className="rounded-xl bg-destructive/10 px-4 py-3 text-sm font-semibold text-destructive">{error}</p>}
      {connection === null && !error && <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />}

      {connection && (
        <>
          <p className={`text-sm ${connection.connected ? "text-foreground" : "text-muted-foreground"}`}>
            {connection.connected ? "Connected to Amazon Alexa." : "Not connected."}
          </p>
          {connection.needsReconnect && (
            <p className="flex items-start gap-2 rounded-xl bg-amber-500/10 px-4 py-3 text-sm font-semibold text-amber-800 dark:text-amber-300">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              Amazon stopped accepting HomeHub's sign-in. Connect again to bring the Echos back to the wall screen.
            </p>
          )}
          {connection.problem && <p className="text-sm text-muted-foreground">{connection.problem}</p>}
          {connection.echos.length > 0 && (
            <div className="text-sm">
              <p className="font-semibold text-foreground">Echos the wall screen can play on</p>
              <ul className="mt-1 list-disc pl-5 text-muted-foreground">
                {connection.echos.map((echo, index) => <li key={`${index}:${echo.name}`} className="break-words">{echo.name}{echo.group ? " (speaker group)" : ""}</li>)}
              </ul>
            </div>
          )}

          {connection.canManage ? (
            <>
              {signingIn ? (
                <div className="space-y-3 rounded-xl border border-border bg-muted/40 p-4 text-sm">
                  <ol className="list-decimal space-y-1 pl-5 text-foreground">
                    <li>In the Amazon tab that opened, sign in with the account your Echos use. HomeHub never sees your password.</li>
                    <li>Amazon then shows a "page not found" page. That's expected.</li>
                    <li>Copy the whole address from that tab's address bar, paste it here, and press Finish.</li>
                  </ol>
                  <textarea
                    value={address}
                    onChange={event => setAddress(event.target.value)}
                    rows={3}
                    spellCheck={false}
                    autoComplete="off"
                    placeholder="https://www.amazon.com/ap/maplanding?…"
                    aria-label="The address Amazon ended on"
                    className="w-full rounded-lg border border-border bg-background px-3 py-2 font-mono text-xs"
                  />
                  <div className="flex flex-wrap gap-2">
                    <Button type="button" onClick={() => void finish()} disabled={busy !== null || !address.trim()}>
                      {busy === "finish" && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                      Finish
                    </Button>
                    <Button type="button" variant="outline" onClick={() => { setSigningIn(false); setAddress(""); }} disabled={busy !== null}>Cancel</Button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap gap-2">
                  <Button type="button" onClick={() => void start()} disabled={busy !== null}>
                    {busy === "start" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <ExternalLink className="mr-2 h-4 w-4" />}
                    {connection.connected ? (connection.needsReconnect ? "Reconnect Alexa" : "Connect again") : "Connect Alexa"}
                  </Button>
                  {connection.connected && (
                    <Button type="button" variant="outline" onClick={() => void disconnect()} disabled={busy !== null}>
                      {busy === "disconnect" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Unplug className="mr-2 h-4 w-4" />}
                      Disconnect
                    </Button>
                  )}
                </div>
              )}
              <div className="rounded-xl border border-border p-4 text-xs text-muted-foreground">
                <p className="flex items-center gap-2 font-semibold text-foreground"><Speaker className="h-4 w-4" /> Before connecting, in the Alexa app:</p>
                <ul className="mt-2 list-disc space-y-1 pl-5">
                  <li>Turn off Voice Purchasing (Settings → Account Settings → Voice Purchasing), or set a purchase code.</li>
                  <li>Turn on the explicit filter (Settings → Music &amp; Podcasts → Explicit Language Filter) if explicit music should stay off. Alexa picks the exact songs, so HomeHub's own explicit setting can't check every one.</li>
                </ul>
              </div>
            </>
          ) : (
            <p className="text-xs text-muted-foreground">A household administrator can connect or disconnect Alexa.</p>
          )}
        </>
      )}
    </div>
  );
}
