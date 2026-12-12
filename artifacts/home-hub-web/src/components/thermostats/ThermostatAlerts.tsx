import { useCallback, useEffect, useState } from "react";
import { Link } from "wouter";
import { AlertTriangle, BellRing, Loader2, MonitorSmartphone, WifiOff } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

// Thermostat alerts in the signed-in app: a banner (Home), and Settings →
// Thermostats for the limits and the wall screen's main thermostat. The server
// checks about every 10 minutes and raises an alert once per crossing.

export interface ThermostatAlert {
  name: string;
  place: string;
  kind: "low" | "high" | "offline";
  temperatureF: number | null;
  limitF: number | null;
  startedAt: string;
}

const POLL_MS = 5 * 60_000;

export function useThermostatAlerts() {
  const [alerts, setAlerts] = useState<ThermostatAlert[]>([]);
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const response = await fetch("/api/thermostats/alerts", { cache: "no-store" });
        if (!response.ok) return;
        const body = await response.json() as { alerts?: ThermostatAlert[] };
        if (!cancelled && Array.isArray(body.alerts)) setAlerts(body.alerts);
      } catch {
        // Keep what's shown.
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), POLL_MS);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, []);
  return alerts;
}

function since(iso: string): string {
  const date = new Date(iso);
  const sameDay = date.toDateString() === new Date().toDateString();
  return sameDay ? `since ${date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}` : `since ${date.toLocaleDateString([], { weekday: "short", hour: "numeric", minute: "2-digit" })}`;
}

export function alertLine(alert: ThermostatAlert): string {
  const where = `${alert.place} · ${alert.name}`;
  const temp = alert.temperatureF === null ? null : `${Math.round(alert.temperatureF)}°F`;
  const limit = alert.limitF === null ? null : `${Math.round(alert.limitF)}°F`;
  if (alert.kind === "offline") {
    return alert.name.endsWith(" sign-in")
      ? `${alert.name.replace(/ sign-in$/, "")} stopped accepting HomeHub's sign-in, so these thermostats aren't being watched. Reconnect it in Settings → Thermostats`
      : `${where} hasn't reported for hours`;
  }
  if (alert.kind === "low") return `${where} dropped to ${temp ?? "a low temperature"}${limit ? ` (below ${limit})` : ""}`;
  return `${where} rose to ${temp ?? "a high temperature"}${limit ? ` (above ${limit})` : ""}`;
}

/** Red banner while any thermostat alert is active. Shows nothing otherwise. */
export function ThermostatAlertBanner({ className = "" }: { className?: string }) {
  const alerts = useThermostatAlerts();
  if (alerts.length === 0) return null;
  return (
    <div role="alert" className={`rounded-2xl border border-destructive/40 bg-destructive/10 p-4 ${className}`} data-testid="thermostat-alert-banner">
      <ul className="space-y-1.5">
        {alerts.map((alert, index) => (
          <li key={index} className="flex items-start gap-2 text-sm font-semibold text-destructive">
            {alert.kind === "offline" ? <WifiOff className="mt-0.5 h-4 w-4 shrink-0" /> : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />}
            <span>{alertLine(alert)} <span className="font-normal text-destructive/80">· {since(alert.startedAt)}</span></span>
          </li>
        ))}
      </ul>
      <Link href="/settings?section=thermostats" className="mt-2 inline-block text-sm font-semibold text-destructive underline">Thermostats</Link>
    </div>
  );
}

interface ThermostatSetting {
  key?: string;
  name: string;
  place: string;
  showOnWall: boolean;
  alertsEnabled: boolean;
  lowF: number;
  highF: number;
}

interface SettingsResponse {
  canManage: boolean;
  defaults: { lowF: number; highF: number; lowRange: [number, number]; highRange: [number, number]; minSpread: number };
  thermostats: ThermostatSetting[];
}

function SettingRow({ item, data, onSaved }: { item: ThermostatSetting; data: SettingsResponse; onSaved: () => void }) {
  const [low, setLow] = useState(String(item.lowF));
  const [high, setHigh] = useState(String(item.highF));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const editable = data.canManage && !!item.key;

  useEffect(() => { setLow(String(item.lowF)); setHigh(String(item.highF)); }, [item.lowF, item.highF]);

  const save = async (patch: Partial<Pick<ThermostatSetting, "showOnWall" | "alertsEnabled" | "lowF" | "highF">>) => {
    setBusy(true);
    setMessage(null);
    try {
      const response = await fetch("/api/thermostats/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: item.key, ...patch }),
      });
      const body = await response.json().catch(() => null) as { error?: string } | null;
      if (!response.ok) throw new Error(body?.error ?? "Couldn't save.");
      setMessage({ ok: true, text: "Saved." });
      onSaved();
    } catch (err) {
      setMessage({ ok: false, text: err instanceof Error ? err.message : "Couldn't save." });
    } finally {
      setBusy(false);
    }
  };

  const lowNumber = Number(low);
  const highNumber = Number(high);
  const limitsChanged = lowNumber !== item.lowF || highNumber !== item.highF;
  return (
    <div className="space-y-3 rounded-xl border border-border p-4" data-testid="thermostat-setting">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-[11px] font-bold uppercase tracking-[.13em] text-muted-foreground">{item.place}</p>
          <p className="truncate font-semibold text-foreground">{item.name}</p>
        </div>
        <label className={`flex items-center gap-2 text-sm ${editable ? "text-foreground" : "text-muted-foreground"}`}>
          <input type="radio" name="wall-thermostat" className="h-4 w-4" checked={item.showOnWall} disabled={!editable || busy}
            onChange={() => void save({ showOnWall: true })} />
          <MonitorSmartphone className="h-4 w-4" /> Wall screen Home
        </label>
      </div>
      <label className={`flex items-center gap-2 text-sm ${editable ? "text-foreground" : "text-muted-foreground"}`}>
        <input type="checkbox" className="h-4 w-4" checked={item.alertsEnabled} disabled={!editable || busy}
          onChange={event => void save({ alertsEnabled: event.target.checked })} />
        <BellRing className="h-4 w-4" /> Alert if it gets too cold, too warm, or stops reporting
      </label>
      {item.alertsEnabled && (
        <form className="flex flex-wrap items-end gap-3" onSubmit={event => { event.preventDefault(); void save({ lowF: lowNumber, highF: highNumber }); }}>
          <label className="text-xs font-semibold text-muted-foreground">
            Below (°F)
            <Input type="number" inputMode="numeric" className="mt-1 w-24" value={low} onChange={event => setLow(event.target.value)}
              min={data.defaults.lowRange[0]} max={data.defaults.lowRange[1]} step={1} disabled={!editable || busy} aria-label={`${item.name} low limit`} />
          </label>
          <label className="text-xs font-semibold text-muted-foreground">
            Above (°F)
            <Input type="number" inputMode="numeric" className="mt-1 w-24" value={high} onChange={event => setHigh(event.target.value)}
              min={data.defaults.highRange[0]} max={data.defaults.highRange[1]} step={1} disabled={!editable || busy} aria-label={`${item.name} high limit`} />
          </label>
          {editable && limitsChanged && (
            <Button type="submit" size="sm" disabled={busy || !Number.isFinite(lowNumber) || !Number.isFinite(highNumber)}>
              {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save limits
            </Button>
          )}
        </form>
      )}
      {message && <p role="status" className={`text-sm font-semibold ${message.ok ? "text-emerald-700 dark:text-emerald-400" : "text-destructive"}`}>{message.text}</p>}
    </div>
  );
}

/** Settings → Thermostats: which one the wall screen shows on Home, and each one's alert limits. */
export function ThermostatAlertSettings() {
  const [data, setData] = useState<SettingsResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/thermostats/settings", { cache: "no-store" });
      if (!response.ok) throw new Error();
      setData(await response.json() as SettingsResponse);
      setError(null);
    } catch {
      setError("Couldn't load the thermostat alert settings.");
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  if (error) return <p className="text-sm text-destructive">{error}</p>;
  if (!data || data.thermostats.length === 0) return null;
  return (
    <div className="space-y-3" data-testid="thermostat-alert-settings">
      <div>
        <p className="font-semibold text-foreground">Wall screen and alerts</p>
        <p className="text-sm text-muted-foreground">
          The wall screen's Home shows the thermostat you pick, and opens all of them (read-only). HomeHub checks about every
          10 minutes and shows an alert here, on Home and on the wall screen when one gets colder or warmer than its limits
          (defaults {data.defaults.lowF}°F and {data.defaults.highF}°F) or stops reporting for 4 hours. It clears once the
          temperature is 2° back inside. HomeHub doesn't send texts or phone notifications yet.
        </p>
        {!data.canManage && <p className="mt-1 text-xs text-muted-foreground">A household administrator can change these.</p>}
      </div>
      {data.thermostats.map((item, index) => <SettingRow key={item.key ?? index} item={item} data={data} onSaved={() => void load()} />)}
    </div>
  );
}
