import { useCallback, useEffect, useState, type FormEvent } from "react";
import { AlertTriangle, Disc3, Loader2, Unplug } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { connectionsChanged } from "@/lib/connectionHealth";

/** HomeHub's pause on signing in to Roborock after Roborock refused codes (9002, 3011 for the day, its HTTP 429, a robot check). */
interface CodeHold {
  problem: "too_many_codes" | "too_many_codes_today" | "too_many_requests" | "robot_check";
  /** When it ends (ISO). */
  until: string;
}

interface RoborockConnection {
  /** false until migration 0139 is applied. */
  ready: boolean;
  canManage: boolean;
  connected: boolean;
  needsReconnect: boolean;
  vacuums: Array<{ name: string; model: string; supported: boolean }>;
  /** Set while the server holds off signing in to Roborock. */
  codeHold?: CodeHold | null;
}

/** "11:00 AM", or "9:15 AM tomorrow": when the hold ends on this browser's clock, rounded up to the minute. */
function holdEnds(until: string, now = new Date()): string {
  const end = new Date(Math.ceil(Date.parse(until) / 60_000) * 60_000);
  const time = end.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (end.toDateString() === now.toDateString()) return time;
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return end.toDateString() === tomorrow.toDateString() ? `${time} tomorrow` : `${time} on ${end.toLocaleDateString([], { weekday: "long" })}`;
}

function holdMessage(hold: CodeHold): string {
  const when = holdEnds(hold.until);
  if (hold.problem === "robot_check") return `Roborock wants a robot check that HomeHub can't do. Try once more after ${when}; HomeHub won't try to get around it.`;
  const first = hold.problem === "too_many_codes_today" ? "Roborock won't send any more codes today."
    : hold.problem === "too_many_requests" ? "Roborock asked HomeHub to slow down."
      : "Roborock is refusing new codes right now.";
  return `${first} Try once more after ${when}. If it says this again on the first try, Roborock may be refusing HomeHub's server; HomeHub won't try to get around it.`;
}

/**
 * Settings → Home & devices → Roborock: connect the family's robot vacuum
 * with the Roborock account's email and the code Roborock emails (never a
 * password). HomeHub keeps Roborock's sign-in, encrypted; never the code.
 * Parents then see the vacuum on Home, and Homie can start it, clean a room,
 * pause it or send it home. Nothing else: no map, settings or camera.
 */
export function RoborockSection() {
  const [connection, setConnection] = useState<RoborockConnection | null>(null);
  const [form, setForm] = useState<"closed" | "email" | "code">("closed");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/roborock/connection", { cache: "no-store" });
      if (!response.ok) throw new Error();
      setConnection(await response.json() as RoborockConnection);
    } catch {
      setError("Couldn't check the Roborock connection.");
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  // The server says when a hold ends; ask it again then (at least hourly, and every 30 s if
  // this browser's clock runs ahead of the server's), so Connect comes back by itself.
  const hold = connection?.codeHold ?? null;
  useEffect(() => {
    if (!hold) return;
    const wait = Date.parse(hold.until) - Date.now() + 1_000;
    const timer = window.setTimeout(() => { void load(); }, wait > 0 ? Math.min(wait, 60 * 60_000) : 30_000);
    return () => window.clearTimeout(timer);
  }, [hold, load]);

  const reset = () => {
    setForm("closed");
    setCode("");
    setPendingId(null);
  };

  /** Roborock refused codes: say when to try once more, with the form closed so nothing is pressed again until then. */
  const holdCodes = (codeHold: CodeHold) => {
    setConnection(current => (current ? { ...current, codeHold } : current));
    reset();
  };

  const askForCode = async () => {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/roborock/connection/code", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      const result = await response.json().catch(() => null) as { id?: string; error?: string; codeHold?: CodeHold } | null;
      if (result?.codeHold) {
        holdCodes(result.codeHold);
        return;
      }
      if (!response.ok || !result?.id) throw new Error(result?.error ?? "Couldn't ask Roborock for a code.");
      setPendingId(result.id);
      setCode("");
      setForm("code");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't ask Roborock for a code.");
    } finally {
      setBusy(false);
    }
  };

  const finish = async () => {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/roborock/connection", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: pendingId, code }),
      });
      const result = await response.json().catch(() => null) as { connected?: boolean; error?: string; problem?: string; codeHold?: CodeHold } | null;
      setCode("");
      if (result?.codeHold) {
        holdCodes(result.codeHold);
        return;
      }
      if (!response.ok) {
        // A wrong code can be tried again; anything else starts over.
        if (result?.problem !== "wrong_code") {
          setPendingId(null);
          setForm("email");
        }
        throw new Error(result?.error ?? "Couldn't connect Roborock.");
      }
      reset();
      setEmail("");
      setDone(true);
      await load();
      connectionsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't connect Roborock.");
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async () => {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/roborock/connection", { method: "DELETE" });
      if (!response.ok) throw new Error("Couldn't disconnect Roborock.");
      setDone(false);
      await load();
      connectionsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't disconnect Roborock.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4" data-testid="roborock-section">
      <p className="text-sm text-muted-foreground">
        Shows the robot vacuum on Home for parents, with Start, Pause, Send home and Clean a room. Homie can do the same at the
        wall screen ("vacuum the kitchen", "send the vacuum home"), but never starts it between 10 PM and 6 AM.
        HomeHub only reads what the vacuum is doing, its battery and its room names: never its map, camera or settings.
      </p>

      <div className="space-y-3 rounded-xl border border-border p-4" data-testid="roborock-connect">
        <p className="flex items-center gap-2 font-semibold text-foreground"><Disc3 className="h-4 w-4" /> Roborock</p>

        {connection === null && !error && <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />}

        {connection && !connection.ready && (
          <p className="text-sm text-muted-foreground">Roborock isn't switched on in HomeHub yet. It will be once the owner finishes setting it up.</p>
        )}

        {connection?.ready && (
          <>
            {!connection.needsReconnect && <p className="text-sm text-muted-foreground">{connection.connected ? "Connected." : "Not connected."}</p>}
            {done && <p role="status" className="rounded-xl bg-emerald-500/10 px-4 py-3 text-sm font-semibold text-emerald-700 dark:text-emerald-400">Roborock is connected.</p>}
            {connection.needsReconnect && (
              <p className="flex items-start gap-2 rounded-xl bg-amber-500/10 px-4 py-3 text-sm font-semibold text-amber-800 dark:text-amber-300">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                Roborock stopped accepting HomeHub's sign-in. Connect it again.
              </p>
            )}

            {connection.connected && connection.vacuums.length > 0 && (
              <ul className="space-y-1 text-sm">
                {connection.vacuums.map((vacuum, index) => (
                  <li key={index} className="flex flex-wrap items-baseline gap-x-2">
                    <span className="font-medium text-foreground">{vacuum.name}</span>
                    {!vacuum.supported && <span className="text-muted-foreground">· HomeHub can't control this model yet</span>}
                  </li>
                ))}
              </ul>
            )}
            {connection.connected && connection.vacuums.length === 0 && (
              <p className="text-sm text-muted-foreground">This Roborock account has no vacuums.</p>
            )}

            {!connection.canManage && <p className="text-xs text-muted-foreground">A household administrator can connect or disconnect Roborock.</p>}

            {connection.canManage && hold && (
              <p role="status" className="flex items-start gap-2 rounded-xl bg-amber-500/10 px-4 py-3 text-sm font-semibold text-amber-800 dark:text-amber-300" data-testid="roborock-code-hold">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <span className="text-pretty">{holdMessage(hold)}</span>
              </p>
            )}

            {connection.canManage && form === "closed" && (
              <div className="flex flex-wrap gap-2">
                <Button type="button" onClick={() => { setForm("email"); setError(null); setDone(false); }} disabled={busy || hold !== null}>
                  <Disc3 className="mr-2 h-4 w-4" />
                  {connection.connected ? (connection.needsReconnect ? "Reconnect Roborock" : "Connect a different account") : "Connect Roborock"}
                </Button>
                {connection.connected && (
                  <Button type="button" variant="outline" onClick={() => void disconnect()} disabled={busy}>
                    {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Unplug className="mr-2 h-4 w-4" />}
                    Disconnect
                  </Button>
                )}
              </div>
            )}

            {connection.canManage && form === "email" && (
              <form className="space-y-3" onSubmit={(event: FormEvent) => { event.preventDefault(); void askForCode(); }}>
                <p className="text-xs text-muted-foreground">
                  Roborock has no official way to connect, so HomeHub signs in the way the Roborock app does, with an emailed code.
                  HomeHub keeps only Roborock's sign-in, encrypted. That sign-in could do anything the Roborock app can, so HomeHub
                  is built to only read the vacuum and start, pause, send home or clean rooms. A Roborock update could break this.
                </p>
                <Input type="email" autoComplete="off" data-1p-ignore data-lpignore="true" placeholder="Roborock app email" value={email} onChange={event => setEmail(event.target.value)} required maxLength={254} aria-label="Roborock email" />
                <p className="text-xs text-muted-foreground">Next, Roborock will email you a code.</p>
                <div className="flex flex-wrap gap-2">
                  <Button type="submit" disabled={busy || !email.trim() || hold !== null}>
                    {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Email me a code
                  </Button>
                  <Button type="button" variant="ghost" onClick={reset} disabled={busy}>Cancel</Button>
                </div>
              </form>
            )}

            {connection.canManage && form === "code" && (
              <form className="space-y-3" onSubmit={(event: FormEvent) => { event.preventDefault(); void finish(); }}>
                <p className="text-sm text-muted-foreground">Roborock emailed you a code. Enter it here.</p>
                <Input inputMode="numeric" autoComplete="one-time-code" placeholder="123456" value={code} onChange={event => setCode(event.target.value)} required maxLength={12} aria-label="Roborock code" autoFocus />
                <div className="flex flex-wrap gap-2">
                  <Button type="submit" disabled={busy || !code.trim() || hold !== null}>
                    {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Finish connecting
                  </Button>
                  <Button type="button" variant="ghost" onClick={() => void askForCode()} disabled={busy || hold !== null}>Send a new code</Button>
                  <Button type="button" variant="ghost" onClick={reset} disabled={busy}>Cancel</Button>
                </div>
              </form>
            )}

            {connection.canManage && connection.connected && form === "closed" && (
              <p className="text-xs text-muted-foreground">
                Disconnect deletes HomeHub's copy of the sign-in. Roborock gives HomeHub no way to sign itself out, so nothing
                changes in the Roborock app.
              </p>
            )}
          </>
        )}

        {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
      </div>
    </div>
  );
}
