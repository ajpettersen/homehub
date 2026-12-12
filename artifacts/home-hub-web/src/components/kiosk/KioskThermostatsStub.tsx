import { useCallback, useEffect, useState } from "react";
import { Thermometer, TriangleAlert, X } from "lucide-react";
import { KIOSK_TEXT } from "./kioskSizes";

// STAND-IN for components/kiosk/KioskThermostats.tsx, which the thermostats
// work ships with GET /api/kiosk/thermostats. Same exports and shapes, so
// swapping is one import line in pages/Kiosk.tsx and KioskHomeTiles.tsx; then
// delete this file. Until that route exists the request fails, `data` stays
// null and Home shows no Temperature tile and no alert.

export interface KioskThermostat {
  name: string;
  place: string;
  temperature: number | null;
  unit: "F" | "C";
  mode: "heat" | "cool" | "auto" | "off" | "other";
  heatSetpoint: number | null;
  coolSetpoint: number | null;
  running: "heating" | "cooling" | "idle" | null;
  humidity: number | null;
  online: boolean;
  /** Exactly one: the one Home shows (the main floor). */
  main: boolean;
  alert: "low" | "high" | "offline" | null;
  asOf: string | null;
}
export interface KioskThermostatAlert { name: string; place: string; kind: "low" | "high" | "offline"; temperature: number | null; unit: "F" | "C" }
export interface KioskThermostatsData { thermostats: KioskThermostat[]; alerts: KioskThermostatAlert[] }

const POLL_MS = 5 * 60_000;

export function useKioskThermostats(): { data: KioskThermostatsData | null; reload: () => Promise<void> } {
  const [data, setData] = useState<KioskThermostatsData | null>(null);
  const reload = useCallback(async () => {
    try {
      const response = await fetch("/api/kiosk/thermostats", { cache: "no-store" });
      if (!response.ok) { setData(null); return; }
      const body = await response.json() as Partial<KioskThermostatsData>;
      setData({ thermostats: Array.isArray(body.thermostats) ? body.thermostats : [], alerts: Array.isArray(body.alerts) ? body.alerts : [] });
    } catch { /* keep the last reading */ }
  }, []);
  useEffect(() => {
    void reload();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void reload(); }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [reload]);
  return { data, reload };
}

function degrees(value: number | null): string {
  return value === null ? "–" : `${Math.round(value)}°`;
}

/** The main reading and what it's doing: { temp: "68°", status: "Heating to 70°" }. */
export function formatMainTemp(t: KioskThermostat): { temp: string; status: string } {
  const temp = degrees(t.temperature);
  if (!t.online) return { temp, status: "Offline" };
  if (t.running === "heating") return { temp, status: `Heating to ${degrees(t.heatSetpoint)}` };
  if (t.running === "cooling") return { temp, status: `Cooling to ${degrees(t.coolSetpoint)}` };
  if (t.mode === "off") return { temp, status: "Off" };
  const set = t.mode === "cool" ? t.coolSetpoint : t.mode === "heat" ? t.heatSetpoint : null;
  if (t.mode === "auto" && t.heatSetpoint !== null && t.coolSetpoint !== null) return { temp, status: `Set to ${degrees(t.heatSetpoint)}–${degrees(t.coolSetpoint)}` };
  return { temp, status: set === null ? "Holding" : `Set to ${degrees(set)}` };
}

function alertText(alert: KioskThermostatAlert): string {
  const where = alert.place === alert.name ? alert.place : `${alert.place} ${alert.name}`;
  return alert.kind === "offline" ? `${where} is offline` : `${where} is ${degrees(alert.temperature)}`;
}

/** Every thermostat, read-only. */
export function KioskThermostatsView({ data, onBack }: { data: KioskThermostatsData; onBack: () => void }) {
  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center bg-black/40 p-4 pt-[max(1rem,6vh)]" onClick={onBack}>
      <div role="dialog" aria-label="Thermostats" onClick={event => event.stopPropagation()} className="w-full max-w-3xl rounded-[2.25rem] bg-card p-7 shadow-2xl">
        <div className="mb-5 flex items-center gap-3">
          <Thermometer className="h-8 w-8 text-primary" />
          <h2 className="flex-1 font-serif text-3xl font-semibold">Thermostats</h2>
          <button type="button" onClick={onBack} className="flex h-14 w-14 items-center justify-center rounded-full active:bg-muted" aria-label="Close"><X className="h-7 w-7" /></button>
        </div>
        <ul className="grid gap-3 sm:grid-cols-2">
          {data.thermostats.slice(0, 8).map((t, index) => {
            const { temp, status } = formatMainTemp(t);
            return (
              <li key={index} className={`rounded-3xl border p-5 ${t.alert ? "border-amber-400/60 bg-amber-500/10" : "border-border bg-background/60"}`}>
                <p className={`truncate text-muted-foreground ${KIOSK_TEXT.label}`}>{t.place}</p>
                <p className="truncate text-lg">{t.name}</p>
                <p className="mt-2 font-serif text-5xl font-medium tabular-nums">{temp}</p>
                <p className="mt-1 truncate text-base text-muted-foreground">{status}</p>
              </li>
            );
          })}
        </ul>
        <p className="mt-5 text-base text-muted-foreground">Change the temperature in the thermostat's own app.</p>
      </div>
    </div>
  );
}

export const THERMOSTAT_ALERT_HEIGHT = 48;

/** One line across Home; tapping it opens the thermostats. */
export function KioskThermostatAlertBanner({ alerts, onOpen }: { alerts: KioskThermostatAlert[]; onOpen?: () => void }) {
  if (alerts.length === 0) return null;
  return (
    <button type="button" onClick={onOpen} className="flex w-full shrink-0 items-center gap-3 rounded-full border border-amber-400/60 bg-amber-50/85 px-5 text-left text-amber-900 shadow-[0_8px_32px_-12px_rgb(0_0_0/0.35)] backdrop-blur-2xl active:opacity-80 dark:bg-amber-950/60 dark:text-amber-100" style={{ height: THERMOSTAT_ALERT_HEIGHT }}>
      <TriangleAlert className="h-5 w-5 shrink-0" />
      <span className="min-w-0 flex-1 truncate text-lg">{alerts.map(alertText).join(" · ")}</span>
    </button>
  );
}
