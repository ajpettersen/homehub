import { useCallback, useEffect, useState } from "react";
import { Link } from "wouter";
import { AlertTriangle, Droplets, Thermometer, WifiOff } from "lucide-react";

/** One thermostat as /api/thermostats returns it (read-only). */
export interface ThermostatReading {
  provider: "honeywell" | "ecobee";
  place: string;
  name: string;
  unit: "F" | "C";
  temperature: number | null;
  humidity: number | null;
  outdoorTemperature: number | null;
  mode: "heat" | "cool" | "auto" | "off" | "other";
  heatSetpoint: number | null;
  coolSetpoint: number | null;
  hold: "schedule" | "temporary" | "permanent" | null;
  online: boolean;
}

export interface ThermostatProviderStatus {
  provider: "honeywell" | "ecobee";
  connected: boolean;
  problem: string | null;
  problemMessage: string | null;
  readAt: string | null;
}

export interface ThermostatsSnapshot {
  thermostats: ThermostatReading[];
  providers: ThermostatProviderStatus[];
}

const REFRESH_MS = 5 * 60_000;

/** Loads /api/thermostats, and again every five minutes while the page is open (the server caches for as long). */
export function useThermostats() {
  const [snapshot, setSnapshot] = useState<ThermostatsSnapshot | null>(null);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/thermostats", { cache: "no-store" });
      if (!response.ok) throw new Error();
      setSnapshot(await response.json() as ThermostatsSnapshot);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [load]);

  return { snapshot, failed, reload: load };
}

function degrees(value: number | null, unit: "F" | "C"): string {
  if (value === null) return "–";
  return `${unit === "C" ? Math.round(value * 2) / 2 : Math.round(value)}°`;
}

/** "Heat to 62°", "Cool to 76°", "Auto 62–76°", "Off". */
export function targetLabel(reading: ThermostatReading): string {
  const { mode, heatSetpoint, coolSetpoint, unit } = reading;
  if (mode === "off") return "Off";
  if (mode === "heat") return `Heat to ${degrees(heatSetpoint, unit)}`;
  if (mode === "cool") return `Cool to ${degrees(coolSetpoint, unit)}`;
  if (mode === "auto" && heatSetpoint !== null && coolSetpoint !== null) return `Auto ${degrees(heatSetpoint, unit)}–${degrees(coolSetpoint, unit)}`;
  return "Set by the thermostat";
}

function holdLabel(hold: ThermostatReading["hold"]): string | null {
  if (hold === "permanent") return "Holding";
  if (hold === "temporary") return "Temporary hold";
  return null;
}

/** "just now", "4 min ago", "2 hr ago". */
export function ageLabel(iso: string | null, now = Date.now()): string | null {
  if (!iso) return null;
  const minutes = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
  if (!Number.isFinite(minutes)) return null;
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  return `${Math.round(minutes / 60)} hr ago`;
}

export function ThermostatTile({ reading }: { reading: ThermostatReading }) {
  const hold = holdLabel(reading.hold);
  return (
    <div className="rounded-2xl border border-border bg-card p-4 shadow-sm" data-testid="thermostat-tile">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-[11px] font-bold uppercase tracking-[.13em] text-muted-foreground">{reading.place}</p>
          <p className="truncate text-sm font-semibold text-foreground">{reading.name}</p>
        </div>
        {!reading.online && (
          <span className="flex shrink-0 items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-xs font-semibold text-amber-800 dark:text-amber-300">
            <WifiOff className="h-3 w-3" /> Offline
          </span>
        )}
      </div>
      <div className="mt-2 flex items-end gap-3">
        <span className="font-serif text-4xl font-bold text-foreground">{degrees(reading.temperature, reading.unit)}</span>
        {reading.humidity !== null && (
          <span className="mb-1 flex items-center gap-1 text-sm text-muted-foreground"><Droplets className="h-3.5 w-3.5" />{reading.humidity}%</span>
        )}
      </div>
      <p className="mt-1 text-sm text-muted-foreground">
        {targetLabel(reading)}{hold ? ` · ${hold}` : ""}
      </p>
    </div>
  );
}

function ProblemNote({ status }: { status: ThermostatProviderStatus }) {
  if (!status.problemMessage) return null;
  const age = ageLabel(status.readAt);
  return (
    <p className="flex items-start gap-2 rounded-xl bg-amber-500/10 px-4 py-3 text-sm font-semibold text-amber-800 dark:text-amber-300" role="status">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
      <span>{status.problemMessage}{age ? ` Showing what it said ${age}.` : ""}</span>
    </p>
  );
}

/** Every connected thermostat, with any problem above them. Used in Settings → Thermostats. */
export function ThermostatList({ snapshot }: { snapshot: ThermostatsSnapshot }) {
  return (
    <div className="space-y-3">
      {snapshot.providers.map(status => <ProblemNote key={status.provider} status={status} />)}
      {snapshot.thermostats.length > 0 && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {snapshot.thermostats.map((reading, index) => <ThermostatTile key={`${reading.provider}-${index}`} reading={reading} />)}
        </div>
      )}
    </div>
  );
}

/**
 * The Home page's thermostat row. Shows nothing at all until a thermostat is
 * connected, so households without one never see it.
 */
export function HomeThermostats({ className = "" }: { className?: string }) {
  const { snapshot } = useThermostats();
  if (!snapshot) return null;
  const connected = snapshot.providers.some(status => status.connected);
  if (!connected) return null;
  const problems = snapshot.providers.filter(status => status.problemMessage);
  if (snapshot.thermostats.length === 0 && problems.length === 0) return null;
  return (
    <section className={`space-y-3 ${className}`} aria-label="Thermostats" data-testid="home-thermostats">
      <div className="flex items-center justify-between">
        <h2 className="flex items-center gap-2 text-2xl font-serif font-semibold">
          <Thermometer className="h-5 w-5 text-primary" /> Thermostats
        </h2>
        <Link href="/settings?section=thermostats" className="text-sm font-semibold text-muted-foreground hover:text-foreground">Settings</Link>
      </div>
      <ThermostatList snapshot={snapshot} />
    </section>
  );
}
