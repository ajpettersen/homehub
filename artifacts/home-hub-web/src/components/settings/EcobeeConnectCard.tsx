import { useCallback, useEffect, useState, type FormEvent } from "react";
import { AlertTriangle, Loader2, Thermometer, Unplug } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { connectionsChanged } from "@/lib/connectionHealth";

interface EcobeeConnection {
  canManage: boolean;
  connected: boolean;
  needsReconnect: boolean;
  /** Connected with "Allow changing the temperature" (asked ecobee for write access). */
  allowChanges?: boolean;
}

/**
 * Settings → Thermostats: connect ecobee with the ecobee.com email and
 * password. The password goes to HomeHub's server once and is not kept;
 * only ecobee's sign-in token is stored.
 */
export function EcobeeConnectCard({ onChange }: { onChange: () => void }) {
  const [connection, setConnection] = useState<EcobeeConnection | null>(null);
  const [form, setForm] = useState<"closed" | "login" | "code">("closed");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [mfa, setMfa] = useState<{ id: string; type: "otp" | "sms" } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [broader, setBroader] = useState(false);
  const [allowChanges, setAllowChanges] = useState(true);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/ecobee/connection", { cache: "no-store" });
      if (!response.ok) throw new Error();
      setConnection(await response.json() as EcobeeConnection);
    } catch {
      setError("Couldn't check the ecobee connection.");
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const reset = () => {
    setForm("closed");
    setPassword("");
    setCode("");
    setMfa(null);
  };

  const connected = async (broaderAccess = false) => {
    setBroader(broaderAccess);
    reset();
    setEmail("");
    setDone(true);
    await load();
    connectionsChanged();
    onChange();
  };

  const post = async (url: string, body: unknown) => {
    const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const result = await response.json().catch(() => null) as { connected?: boolean; broaderAccess?: boolean; mfa?: { id: string; type: "otp" | "sms" }; error?: string; problem?: string } | null;
    return { ok: response.ok, result };
  };

  const signIn = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const { ok, result } = await post("/api/ecobee/connection", { email, password, allowChanges });
      setPassword("");
      if (!ok) throw new Error(result?.error ?? "Couldn't connect ecobee.");
      if (result?.mfa) {
        setMfa(result.mfa);
        setForm("code");
        return;
      }
      await connected(result?.broaderAccess === true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't connect ecobee.");
    } finally {
      setBusy(false);
    }
  };

  const sendCode = async (event: FormEvent) => {
    event.preventDefault();
    if (!mfa) return;
    setBusy(true);
    setError(null);
    try {
      const { ok, result } = await post("/api/ecobee/connection/mfa", { id: mfa.id, code });
      setCode("");
      if (!ok) {
        if (result?.problem !== "wrong_code") reset();
        throw new Error(result?.error ?? "Couldn't connect ecobee.");
      }
      await connected(result?.broaderAccess === true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't connect ecobee.");
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async () => {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/ecobee/connection", { method: "DELETE" });
      if (!response.ok) throw new Error("Couldn't disconnect ecobee.");
      setDone(false);
      await load();
      connectionsChanged();
      onChange();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't disconnect ecobee.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3 rounded-xl border border-border p-4" data-testid="ecobee-connect">
      <p className="flex items-center gap-2 font-semibold text-foreground"><Thermometer className="h-4 w-4" /> ecobee</p>

      {connection === null && !error && <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />}

      {connection && (
        <>
          <p className="text-sm text-muted-foreground">
            {!connection.connected ? "Not connected." : connection.allowChanges ? "Connected. Parents can change the temperature from HomeHub." : "Connected, read-only. To change the temperature from HomeHub, connect again with \"Allow changing the temperature\" ticked."}
          </p>
          {done && <p role="status" className="rounded-xl bg-emerald-500/10 px-4 py-3 text-sm font-semibold text-emerald-700 dark:text-emerald-400">ecobee is connected. Its thermostats now show here and on Home.</p>}
          {done && broader && <p className="text-xs text-muted-foreground">ecobee gave HomeHub more access than it asked for (it can change settings). HomeHub only uses what it asked for, and its sign-in token never leaves HomeHub's server.</p>}
          {connection.needsReconnect && (
            <p className="flex items-start gap-2 rounded-xl bg-amber-500/10 px-4 py-3 text-sm font-semibold text-amber-800 dark:text-amber-300">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              ecobee stopped accepting HomeHub's sign-in (a changed password does this). Connect it again.
            </p>
          )}

          {!connection.canManage && <p className="text-xs text-muted-foreground">A household administrator can connect or disconnect ecobee.</p>}

          {connection.canManage && form === "closed" && (
            <div className="flex flex-wrap gap-2">
              <Button type="button" onClick={() => { setForm("login"); setError(null); setDone(false); }} disabled={busy}>
                <Thermometer className="mr-2 h-4 w-4" />
                {connection.connected ? (connection.needsReconnect ? "Reconnect ecobee" : "Connect a different account") : "Connect ecobee"}
              </Button>
              {connection.connected && (
                <Button type="button" variant="outline" onClick={() => void disconnect()} disabled={busy}>
                  {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Unplug className="mr-2 h-4 w-4" />}
                  Disconnect
                </Button>
              )}
            </div>
          )}

          {connection.canManage && form === "login" && (
            <form className="space-y-3" onSubmit={event => void signIn(event)}>
              <p className="text-xs text-muted-foreground">
                ecobee no longer gives out developer keys, so HomeHub signs in the way ecobee.com does. Your password is used once
                and not saved; HomeHub keeps only ecobee's sign-in token, encrypted. It never asks for your account or personal details.
                This isn't an official ecobee connection, so an ecobee update could break it.
              </p>
              <label className="flex items-start gap-2 text-sm text-foreground">
                <input type="checkbox" className="mt-1 h-4 w-4" checked={allowChanges} onChange={event => setAllowChanges(event.target.checked)} />
                <span>
                  Allow changing the temperature from HomeHub
                  <span className="block text-xs text-muted-foreground">Parents only, in the signed-in app, between 50° and 80° (heat) and never turning it off. The wall screen can't change it. Untick to keep ecobee read-only.</span>
                </span>
              </label>
              <Input type="email" autoComplete="username" placeholder="ecobee.com email" value={email} onChange={event => setEmail(event.target.value)} required maxLength={254} aria-label="ecobee email" />
              <Input type="password" autoComplete="current-password" placeholder="ecobee.com password" value={password} onChange={event => setPassword(event.target.value)} required maxLength={256} aria-label="ecobee password" />
              <div className="flex flex-wrap gap-2">
                <Button type="submit" disabled={busy || !email || !password}>
                  {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Sign in to ecobee
                </Button>
                <Button type="button" variant="ghost" onClick={reset} disabled={busy}>Cancel</Button>
              </div>
            </form>
          )}

          {connection.canManage && form === "code" && mfa && (
            <form className="space-y-3" onSubmit={event => void sendCode(event)}>
              <p className="text-sm text-muted-foreground">
                {mfa.type === "sms" ? "ecobee texted you a code. Enter it here." : "Enter the code from your authenticator app."}
              </p>
              <Input inputMode="numeric" autoComplete="one-time-code" placeholder="123456" value={code} onChange={event => setCode(event.target.value)} required maxLength={10} aria-label="ecobee code" />
              <div className="flex flex-wrap gap-2">
                <Button type="submit" disabled={busy || !code}>
                  {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Finish connecting
                </Button>
                <Button type="button" variant="ghost" onClick={reset} disabled={busy}>Cancel</Button>
              </div>
            </form>
          )}
        </>
      )}

      {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
    </div>
  );
}
