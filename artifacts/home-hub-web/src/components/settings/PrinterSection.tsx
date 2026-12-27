import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link } from "wouter";
import { AlertTriangle, Loader2, Printer, Unplug } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { connectionsChanged } from "@/lib/connectionHealth";
import { printerStatusText } from "@/lib/printerStatusText";
import { settingsLink } from "@/lib/settingsLinks";

interface PrinterConnection {
  /** false until migration 0158 is applied. */
  available: boolean;
  canManage: boolean;
  connected: boolean;
  /** The wall tablet's app, which is what talks to the printer. */
  tablet?: "missing" | "offline" | "checking" | "old_app" | "ready";
  status?: string;
  hasAddress?: boolean;
}

/** How often Settings looks again while it's open: finding the printer takes the tablet up to a minute or two. */
const REFRESH_MS = 10_000;

/**
 * Settings → Home & devices → 3D printer: a Bambu Lab printer, watched only,
 * with the access code from its own screen. No Bambu account. The wall
 * tablet's app reads it over the home Wi-Fi; the code is never shown again
 * (the server has no answer that carries it).
 */
export function PrinterSection() {
  const [connection, setConnection] = useState<PrinterConnection | null>(null);
  const [editing, setEditing] = useState(false);
  const [code, setCode] = useState("");
  const [address, setAddress] = useState("");
  const [withAddress, setWithAddress] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (quiet = false) => {
    try {
      const response = await fetch("/api/printer/connection", { cache: "no-store" });
      if (!response.ok) throw new Error();
      setConnection(await response.json() as PrinterConnection);
    } catch {
      if (!quiet) setError("Couldn't check the 3D printer.");
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void load(true); }, REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [load]);

  const close = () => {
    setEditing(false);
    setCode("");
    setAddress("");
    setWithAddress(false);
    setError(null);
  };

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/printer/connection", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, ...(withAddress && address.trim() ? { address } : {}) }),
      });
      if (!response.ok) {
        const result = await response.json().catch(() => null) as { error?: string } | null;
        throw new Error(result?.error ?? "Couldn't save that. Try again.");
      }
      close();
      await load();
      connectionsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save that. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async () => {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/printer/connection", { method: "DELETE" });
      if (!response.ok) throw new Error();
      close();
      await load();
      connectionsChanged();
    } catch {
      setError("Couldn't disconnect it. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const said = connection?.available ? printerStatusText(connection.connected ? connection.status : undefined, connection.tablet) : null;
  const needsAddress = connection?.status === "unreachable" || connection?.status === "several";

  return (
    <div className="space-y-4" data-testid="printer-section">
      <p className="text-sm text-muted-foreground">
        For a Bambu Lab printer. Parents see what's printing on Home and get a phone alert when a print is done, didn't finish or
        needs help, and the wall screen says when one is done. HomeHub only watches: it can't start, pause or stop a print or
        change anything on the printer, and it doesn't use the camera or your Bambu account.
      </p>

      <div className="space-y-3 rounded-xl border border-border p-4">
        <p className="flex items-center gap-2 font-semibold text-foreground"><Printer className="h-4 w-4" aria-hidden /> 3D printer</p>

        {connection === null && !error && <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />}

        {connection && !connection.available && (
          <p className="text-sm text-muted-foreground">The 3D printer isn't switched on in HomeHub yet. It will be after the next server update.</p>
        )}

        {connection?.available && said && (
          <>
            <div role="status" className={said.tone === "warn" ? "flex items-start gap-2 rounded-xl bg-amber-500/10 px-4 py-3 text-sm text-amber-800 dark:text-amber-300" : "text-sm text-muted-foreground"}>
              {said.tone === "warn" && <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />}
              <div className="min-w-0 space-y-1">
                <p className={said.tone === "warn" ? "font-semibold" : said.tone === "good" ? "font-semibold text-emerald-700 dark:text-emerald-400" : ""}>{said.title}</p>
                {said.detail && <p className="text-pretty">{said.detail}</p>}
                {said.relay && <Link href={settingsLink("music", "sonos")} className="inline-flex min-h-11 items-center font-semibold underline underline-offset-2 sm:min-h-0">Open the wall screen app's setup</Link>}
              </div>
            </div>

            {!connection.canManage && <p className="text-xs text-muted-foreground">A household administrator can connect or disconnect the printer.</p>}

            {connection.canManage && !editing && (
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant={connection.connected && connection.status !== "code_refused" ? "outline" : "default"} className="max-sm:px-3" onClick={() => { setEditing(true); setWithAddress(needsAddress); setError(null); }} disabled={busy}>
                  {connection.connected ? (needsAddress ? "Enter its address" : "Enter a new code") : "Connect the printer"}
                </Button>
                {connection.connected && (
                  <Button type="button" variant="outline" className="max-sm:px-3" onClick={() => void disconnect()} disabled={busy}>
                    {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Unplug className="mr-2 h-4 w-4" />}Disconnect
                  </Button>
                )}
              </div>
            )}

            {connection.canManage && editing && (
              <form className="space-y-3" autoComplete="off" onSubmit={(event: FormEvent) => { event.preventDefault(); void save(); }}>
                <div className="space-y-1 text-sm text-muted-foreground">
                  <p className="font-medium text-foreground">Find the access code on the printer's own screen</p>
                  <p>P1S: Settings (the gear), then WLAN. Access Code is near the bottom.</p>
                  <p>P2S: Settings (the gear), then WLAN, under your Wi-Fi's name. On some versions it's under LAN Mode instead.</p>
                  <p>If it's all zeros, tap the refresh arrow beside it to make one. Leave LAN Only and Developer Mode as they are.</p>
                </div>
                <label className="block space-y-1">
                  <span className="text-sm font-medium text-foreground">Access code</span>
                  <Input value={code} onChange={event => setCode(event.target.value)} required maxLength={24} autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false} data-1p-ignore data-lpignore="true" className="font-mono" autoFocus />
                </label>
                {withAddress ? (
                  <label className="block space-y-1">
                    <span className="text-sm font-medium text-foreground">Address (IP), shown beside the code</span>
                    <Input value={address} onChange={event => setAddress(event.target.value)} maxLength={20} inputMode="decimal" placeholder="192.168.1.40" autoComplete="off" />
                    <span className="block text-xs text-muted-foreground">Only needed when the tablet can't find the printer by itself. HomeHub never shows a saved code, so enter it again too.</span>
                  </label>
                ) : (
                  <button type="button" onClick={() => setWithAddress(true)} className="min-h-11 text-sm font-medium text-muted-foreground underline underline-offset-2 hover:text-foreground sm:min-h-0">Add its address too</button>
                )}
                <p className="text-xs text-muted-foreground">
                  HomeHub keeps the code encrypted and gives it only to your wall tablet, which connects over your home Wi-Fi. Bambu
                  Lab doesn't offer this as an official connection, so a printer update could stop it working.
                </p>
                <div className="flex flex-wrap gap-2">
                  <Button type="submit" disabled={busy || !code.trim()}>{busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Connect</Button>
                  <Button type="button" variant="ghost" onClick={close} disabled={busy}>Cancel</Button>
                </div>
              </form>
            )}
          </>
        )}

        {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
      </div>
    </div>
  );
}
