import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, Loader2, Thermometer, Unplug } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ThermostatList, useThermostats } from "@/components/thermostats/Thermostats";
import { ThermostatAlertSettings } from "@/components/thermostats/ThermostatAlerts";
import { EcobeeConnectCard } from "@/components/settings/EcobeeConnectCard";
import { connectionsChanged } from "@/lib/connectionHealth";

interface HoneywellConnection {
  appConfigured: boolean;
  redirectUri: string;
  canManage: boolean;
  connected: boolean;
  needsReconnect: boolean;
}

/** What /api/honeywell/callback reports back in ?honeywell=… */
const RESULTS: Record<string, { ok: boolean; text: string }> = {
  connected: { ok: true, text: "Honeywell is connected. Its thermostats now show here and on Home." },
  denied: { ok: false, text: "Honeywell wasn't connected because the request was cancelled." },
  expired: { ok: false, text: "That took too long or was started somewhere else. Please try connecting again." },
  failed: { ok: false, text: "Couldn't connect Honeywell. Please try again." },
};

/** Settings → Thermostats: connect ecobee (Home) and Honeywell Home (the cabin), and see every thermostat's reading. */
export function ThermostatsSection() {
  const [connection, setConnection] = useState<HoneywellConnection | null>(null);
  const [busy, setBusy] = useState<"connect" | "disconnect" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { snapshot, reload, replaceReading } = useThermostats();
  const [result] = useState(() => {
    const value = new URLSearchParams(window.location.search).get("honeywell");
    return value ? RESULTS[value] ?? RESULTS.failed : null;
  });

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/honeywell/connection", { cache: "no-store" });
      if (!response.ok) throw new Error();
      setConnection(await response.json() as HoneywellConnection);
    } catch {
      setError("Couldn't check the Honeywell connection.");
    }
  }, []);

  useEffect(() => {
    void load();
    // Tidy ?honeywell=… out of the address bar so a reload doesn't repeat the message.
    if (new URLSearchParams(window.location.search).has("honeywell")) {
      const url = new URL(window.location.href);
      url.searchParams.delete("honeywell");
      window.history.replaceState(null, "", url.pathname + url.search + url.hash);
    }
  }, [load]);

  const connect = async () => {
    setBusy("connect");
    setError(null);
    try {
      const response = await fetch("/api/honeywell/connection/start", { method: "POST" });
      const body = await response.json().catch(() => null) as { url?: string; error?: string } | null;
      if (!response.ok || !body?.url) throw new Error(body?.error ?? "Couldn't start connecting Honeywell.");
      window.location.assign(body.url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't start connecting Honeywell.");
      setBusy(null);
    }
  };

  const disconnect = async () => {
    setBusy("disconnect");
    setError(null);
    try {
      const response = await fetch("/api/honeywell/connection", { method: "DELETE" });
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: string } | null;
        throw new Error(body?.error ?? "Couldn't disconnect Honeywell.");
      }
      await Promise.all([load(), reload()]);
      connectionsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't disconnect Honeywell.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Shows each thermostat's temperature, humidity, mode and setting here and on Home. HomeHub only reads them;
        change the temperature in the ecobee or Honeywell Home app for now. Readings update about every five minutes.
      </p>

      {result && (
        <p role="status" className={`rounded-xl px-4 py-3 text-sm font-semibold ${result.ok ? "bg-emerald-500/10 text-emerald-700 dark:text-emerald-400" : "bg-destructive/10 text-destructive"}`}>
          {result.text}
        </p>
      )}

      {snapshot && snapshot.thermostats.length + snapshot.providers.filter(status => status.problemMessage).length > 0 && (
        <ThermostatList snapshot={snapshot} onChanged={replaceReading} />
      )}

      <ThermostatAlertSettings />

      <EcobeeConnectCard onChange={() => void reload()} />

      <div className="space-y-3 rounded-xl border border-border p-4">
        <p className="flex items-center gap-2 font-semibold text-foreground"><Thermometer className="h-4 w-4" /> Honeywell Home (Resideo)</p>

        {connection === null && !error && <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />}

        {connection && !connection.appConfigured && (
          <div className="space-y-2 text-sm">
            <p className="font-semibold text-foreground">Honeywell isn't set up for HomeHub yet.</p>
            <p className="text-muted-foreground">
              Create an app at developer.honeywellhome.com, then add <code>HONEYWELL_CONSUMER_KEY</code> and
              {" "}<code>HONEYWELL_CONSUMER_SECRET</code> in Railway. Give the app this callback URL, exactly:
            </p>
            <code className="block break-all rounded-lg bg-muted px-3 py-2 text-xs">{connection.redirectUri}</code>
          </div>
        )}

        {connection?.appConfigured && (
          <>
            <p className="text-sm text-muted-foreground">{connection.connected ? "Connected." : "Not connected."}</p>
            {connection.needsReconnect && (
              <p className="flex items-start gap-2 rounded-xl bg-amber-500/10 px-4 py-3 text-sm font-semibold text-amber-800 dark:text-amber-300">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                Honeywell stopped accepting HomeHub's access. Connect it again to bring the thermostat back.
              </p>
            )}
            {connection.canManage ? (
              <div className="flex flex-wrap gap-2">
                <Button type="button" onClick={() => void connect()} disabled={busy !== null}>
                  {busy === "connect" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Thermometer className="mr-2 h-4 w-4" />}
                  {connection.connected ? (connection.needsReconnect ? "Reconnect Honeywell" : "Connect a different account") : "Connect Honeywell"}
                </Button>
                {connection.connected && (
                  <Button type="button" variant="outline" onClick={() => void disconnect()} disabled={busy !== null}>
                    {busy === "disconnect" ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Unplug className="mr-2 h-4 w-4" />}
                    Disconnect
                  </Button>
                )}
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">A household administrator can connect or disconnect Honeywell.</p>
            )}
          </>
        )}
      </div>

      {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
    </div>
  );
}
