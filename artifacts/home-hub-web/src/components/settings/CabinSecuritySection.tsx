import { useCallback, useEffect, useState, type FormEvent } from "react";
import { AlertTriangle, ExternalLink, Loader2, ShieldCheck, Unplug } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { SecurityList, useCabinSecurity } from "@/components/security/CabinSecurity";
import { connectionsChanged } from "@/lib/connectionHealth";

interface SimplisafeConnection {
  canManage: boolean;
  connected: boolean;
  needsReconnect: boolean;
}

/**
 * Settings → Cabin security: connect SimpliSafe (read-only) and see its status.
 * The parent signs in on SimpliSafe's own page; HomeHub never sees the password.
 */
export function CabinSecuritySection() {
  const [connection, setConnection] = useState<SimplisafeConnection | null>(null);
  const [pending, setPending] = useState<{ id: string; url: string } | null>(null);
  const [pasted, setPasted] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const { snapshot, reload } = useCabinSecurity();

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/simplisafe/connection", { cache: "no-store" });
      if (!response.ok) throw new Error();
      setConnection(await response.json() as SimplisafeConnection);
    } catch {
      setError("Couldn't check the SimpliSafe connection.");
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const start = async () => {
    setBusy(true);
    setError(null);
    setDone(false);
    try {
      const response = await fetch("/api/simplisafe/connection/start", { method: "POST" });
      const body = await response.json().catch(() => null) as { id?: string; url?: string; error?: string } | null;
      if (!response.ok || !body?.id || !body.url) throw new Error(body?.error ?? "Couldn't start connecting SimpliSafe.");
      setPending({ id: body.id, url: body.url });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't start connecting SimpliSafe.");
    } finally {
      setBusy(false);
    }
  };

  const finish = async (event: FormEvent) => {
    event.preventDefault();
    if (!pending) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/simplisafe/connection/code", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: pending.id, code: pasted }),
      });
      const body = await response.json().catch(() => null) as { error?: string; problem?: string } | null;
      setPasted("");
      if (!response.ok) {
        if (body?.problem && body.problem !== "bad_code") setPending(null);
        throw new Error(body?.error ?? "Couldn't connect SimpliSafe.");
      }
      setPending(null);
      setDone(true);
      await Promise.all([load(), reload()]);
      connectionsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't connect SimpliSafe.");
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async () => {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/simplisafe/connection", { method: "DELETE" });
      if (!response.ok) throw new Error("Couldn't disconnect SimpliSafe.");
      setDone(false);
      await Promise.all([load(), reload()]);
      connectionsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't disconnect SimpliSafe.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Shows whether the cabin's SimpliSafe system is armed, and any open doors, water, freeze, smoke or battery alerts, here and on Home.
        HomeHub only looks: arming and disarming stay in the SimpliSafe app, and the wall screen never shows or controls it.
      </p>

      {snapshot && (snapshot.systems.length > 0 || snapshot.problemMessage) && <SecurityList snapshot={snapshot} />}

      <div className="space-y-3 rounded-xl border border-border p-4">
        <p className="flex items-center gap-2 font-semibold text-foreground"><ShieldCheck className="h-4 w-4" /> SimpliSafe</p>
        {connection === null && !error && <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />}
        {connection && (
          <>
            <p className="text-sm text-muted-foreground">{connection.connected ? "Connected." : "Not connected."}</p>
            {done && <p role="status" className="rounded-xl bg-emerald-500/10 px-4 py-3 text-sm font-semibold text-emerald-700 dark:text-emerald-400">SimpliSafe is connected.</p>}
            {connection.needsReconnect && (
              <p className="flex items-start gap-2 rounded-xl bg-amber-500/10 px-4 py-3 text-sm font-semibold text-amber-800 dark:text-amber-300">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                SimpliSafe stopped accepting HomeHub's sign-in. Connect it again.
              </p>
            )}
            {!connection.canManage && <p className="text-xs text-muted-foreground">A household administrator can connect or disconnect SimpliSafe.</p>}

            {connection.canManage && !pending && (
              <div className="flex flex-wrap gap-2">
                <Button type="button" onClick={() => void start()} disabled={busy}>
                  {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <ShieldCheck className="mr-2 h-4 w-4" />}
                  {connection.connected ? (connection.needsReconnect ? "Reconnect SimpliSafe" : "Connect a different account") : "Connect SimpliSafe"}
                </Button>
                {connection.connected && (
                  <Button type="button" variant="outline" onClick={() => void disconnect()} disabled={busy}>
                    <Unplug className="mr-2 h-4 w-4" /> Disconnect
                  </Button>
                )}
              </div>
            )}

            {connection.canManage && pending && (
              <form className="space-y-3" onSubmit={event => void finish(event)}>
                <ol className="list-decimal space-y-2 pl-5 text-sm text-muted-foreground">
                  <li>
                    Open SimpliSafe's sign-in page and sign in there. HomeHub never sees your SimpliSafe password.{" "}
                    <a href={pending.url} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 font-semibold text-primary underline">
                      Open SimpliSafe sign-in <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  </li>
                  <li>
                    After you sign in, SimpliSafe tries to open its iPhone app, so the page stops or shows an error. That's expected.
                    Copy the address that starts with <code>com.simplisafe.mobile://</code>. In Chrome or Edge it's in the developer
                    console (View → Developer → JavaScript Console, the "Failed to launch" line); Safari on a Mac shows it in an alert or the address bar.
                  </li>
                  <li>Paste it here within a few minutes. The code works once.</li>
                </ol>
                <p className="text-xs text-muted-foreground">
                  This isn't an official SimpliSafe connection (SimpliSafe has no public one), so a SimpliSafe update could break it. HomeHub keeps
                  only SimpliSafe's sign-in token, encrypted, and only reads with it.
                </p>
                <Input value={pasted} onChange={event => setPasted(event.target.value)} placeholder="com.simplisafe.mobile://…?code=…" aria-label="SimpliSafe code" maxLength={4000} required autoComplete="off" />
                <div className="flex flex-wrap gap-2">
                  <Button type="submit" disabled={busy || !pasted.trim()}>
                    {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Finish connecting
                  </Button>
                  <Button type="button" variant="ghost" onClick={() => { setPending(null); setPasted(""); }} disabled={busy}>Cancel</Button>
                </div>
              </form>
            )}
          </>
        )}
      </div>

      {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
    </div>
  );
}
