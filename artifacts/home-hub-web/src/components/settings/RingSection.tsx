import { useCallback, useEffect, useState, type FormEvent } from "react";
import { AlertTriangle, BellRing, Loader2, Unplug } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { RingDeviceList, RingEventList, RingProblem, useRing } from "@/components/ring/Ring";
import { RingCameraSettings } from "@/components/ring/RingCameras";
import { connectionsChanged } from "@/lib/connectionHealth";

interface RingConnection {
  canManage: boolean;
  connected: boolean;
  needsReconnect: boolean;
}

type CodeVia = "sms" | "email" | "app" | "unknown";

function codePrompt(via: CodeVia, hint: string | null): string {
  switch (via) {
    case "sms": return `Ring texted a code${hint ? ` to ${hint}` : ""}. Enter it here.`;
    case "email": return "Ring emailed you a code. Enter it here.";
    case "app": return "Enter the code from your authenticator app.";
    default: return "Ring sent you a code by text or email. Enter it here.";
  }
}

/**
 * Settings → Ring: connect the Ring account with its email, password and the
 * code Ring sends, then see the doorbells, cameras and chimes. The password
 * goes to HomeHub's server only to sign in and is not kept; only Ring's
 * sign-in token is stored. Ring's second step needs the password again, so
 * it stays in this form (in memory) until the code is sent or Cancel.
 */
export function RingSection() {
  const [connection, setConnection] = useState<RingConnection | null>(null);
  const [form, setForm] = useState<"closed" | "login" | "code">("closed");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [sent, setSent] = useState<{ via: CodeVia; hint: string | null }>({ via: "unknown", hint: null });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const { snapshot, reload } = useRing();

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/ring/connection", { cache: "no-store" });
      if (!response.ok) throw new Error();
      setConnection(await response.json() as RingConnection);
    } catch {
      setError("Couldn't check the Ring connection.");
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const reset = () => {
    setForm("closed");
    setPassword("");
    setCode("");
  };

  const send = async (withCode: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/ring/connection", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(withCode ? { email, password, code } : { email, password }),
      });
      const result = await response.json().catch(() => null) as { connected?: boolean; needsCode?: boolean; via?: CodeVia; hint?: string | null; error?: string; problem?: string } | null;
      setCode("");
      if (!response.ok) {
        // A wrong code can be tried again; anything else starts over.
        if (result?.problem !== "wrong_code") {
          setPassword("");
          setForm("login");
        }
        throw new Error(result?.error ?? "Couldn't connect Ring.");
      }
      if (result?.needsCode) {
        setSent({ via: result.via ?? "unknown", hint: result.hint ?? null });
        setForm("code");
        return;
      }
      reset();
      setEmail("");
      setDone(true);
      await Promise.all([load(), reload()]);
      connectionsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't connect Ring.");
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async () => {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/ring/connection", { method: "DELETE" });
      if (!response.ok) throw new Error("Couldn't disconnect Ring.");
      setDone(false);
      await Promise.all([load(), reload()]);
      connectionsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't disconnect Ring.");
    } finally {
      setBusy(false);
    }
  };

  const showing = connection?.connected && snapshot?.connected ? snapshot : null;

  return (
    <div className="space-y-4" data-testid="ring-section">
      <p className="text-sm text-muted-foreground">
        Shows your Ring doorbells, cameras and chimes with their batteries, and recent rings and motion, here and on Home, for parents only.
        Parents can watch a camera live. A camera you allow below can also be opened on the wall screen, by a tap or by voice.
        Video only, nothing is recorded or saved. A doorbell you allow pops up on the wall screen when it rings, and a camera set to “Pop up on motion” when it sees motion.
        While any camera is allowed there, Ring sends HomeHub the same ring and motion alerts as your phones, for every camera on the account; HomeHub keeps them in memory for a day.
      </p>

      <div className="space-y-3 rounded-xl border border-border p-4" data-testid="ring-connect">
        <p className="flex items-center gap-2 font-semibold text-foreground"><BellRing className="h-4 w-4" /> Ring</p>

        {connection === null && !error && <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />}

        {connection && (
          <>
            {/* "Connected." only when it really works: a sign-in Ring stopped accepting says so below instead. */}
            {!connection.needsReconnect && <p className="text-sm text-muted-foreground">{connection.connected ? "Connected." : "Not connected."}</p>}
            {done && <p role="status" className="rounded-xl bg-emerald-500/10 px-4 py-3 text-sm font-semibold text-emerald-700 dark:text-emerald-400">Ring is connected.</p>}
            {connection.needsReconnect && (
              <p className="flex items-start gap-2 rounded-xl bg-amber-500/10 px-4 py-3 text-sm font-semibold text-amber-800 dark:text-amber-300">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                Ring stopped accepting HomeHub's sign-in (a changed password, or removing HomeHub in the Ring app, does this). Connect it again.
              </p>
            )}

            {!connection.canManage && <p className="text-xs text-muted-foreground">A household administrator can connect or disconnect Ring.</p>}

            {connection.canManage && form === "closed" && (
              <div className="flex flex-wrap gap-2">
                <Button type="button" onClick={() => { setForm("login"); setError(null); setDone(false); }} disabled={busy}>
                  <BellRing className="mr-2 h-4 w-4" />
                  {connection.connected ? (connection.needsReconnect ? "Reconnect Ring" : "Connect a different account") : "Connect Ring"}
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
              <form className="space-y-3" onSubmit={(event: FormEvent) => { event.preventDefault(); void send(false); }}>
                <p className="text-xs text-muted-foreground">
                  Ring has no official way to connect, so HomeHub signs in the way the Ring app does. Your password is used to sign in
                  and not saved; HomeHub keeps only Ring's sign-in token, encrypted. That token could do anything the Ring app can,
                  so HomeHub is built to only read the device list and recent events. A Ring update could break this.
                </p>
                <Input type="email" autoComplete="off" data-1p-ignore data-lpignore="true" placeholder="Ring email" value={email} onChange={event => setEmail(event.target.value)} required maxLength={254} aria-label="Ring email" />
                <Input type="password" autoComplete="new-password" data-1p-ignore data-lpignore="true" placeholder="Ring password" value={password} onChange={event => setPassword(event.target.value)} required maxLength={256} aria-label="Ring password" />
                <p className="text-xs text-muted-foreground">Next, Ring will text or email you a code.</p>
                <div className="flex flex-wrap gap-2">
                  <Button type="submit" disabled={busy || !email || !password}>
                    {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Send me the code
                  </Button>
                  <Button type="button" variant="ghost" onClick={reset} disabled={busy}>Cancel</Button>
                </div>
              </form>
            )}

            {connection.canManage && form === "code" && (
              <form className="space-y-3" onSubmit={(event: FormEvent) => { event.preventDefault(); void send(true); }}>
                <p className="text-sm text-muted-foreground">{codePrompt(sent.via, sent.hint)}</p>
                <Input inputMode="numeric" autoComplete="one-time-code" placeholder="123456" value={code} onChange={event => setCode(event.target.value)} required maxLength={12} aria-label="Ring code" autoFocus />
                <div className="flex flex-wrap gap-2">
                  <Button type="submit" disabled={busy || !code.trim()}>
                    {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Finish connecting
                  </Button>
                  <Button type="button" variant="ghost" onClick={reset} disabled={busy}>Cancel</Button>
                </div>
              </form>
            )}

            {connection.canManage && connection.connected && form === "closed" && (
              <p className="text-xs text-muted-foreground">
                Ring lists this connection as "HomeHub" in the Ring app under Control Center → Authorized Client Devices.
                Disconnect deletes HomeHub's copy of the sign-in; to also cut it off at Ring, remove "HomeHub" there.
              </p>
            )}
          </>
        )}

        {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
      </div>

      {showing && (
        <>
          <RingProblem snapshot={showing} />
          {(showing.devices.length > 0 || !showing.problemMessage) && (
            <div className="space-y-2">
              <h3 className="font-semibold text-foreground">Devices</h3>
              <RingDeviceList devices={showing.devices} />
            </div>
          )}
          <div className="space-y-2">
            <h3 className="font-semibold text-foreground">Cameras and the wall screen</h3>
            <RingCameraSettings />
          </div>
          {(showing.events.length > 0 || !showing.problemMessage) && (
            <div className="space-y-2">
              <h3 className="font-semibold text-foreground">Recent rings and motion</h3>
              {/* The newest 40: Home has every one behind "See all". */}
              <RingEventList events={showing.events} limit={40} />
              {showing.eventsPartial && <p className="text-xs text-muted-foreground">Ring didn't answer for every camera, so some may be missing.</p>}
            </div>
          )}
        </>
      )}
    </div>
  );
}
