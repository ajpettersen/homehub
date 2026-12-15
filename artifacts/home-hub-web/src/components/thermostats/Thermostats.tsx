import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "wouter";
import { AlertTriangle, CalendarClock, Droplets, Loader2, Minus, Plus, WifiOff } from "lucide-react";
import { settingsLink } from "@/lib/settingsLinks";

/** One thermostat as /api/thermostats returns it. */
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
  /** Opaque handle for changes; only parents get one. */
  key?: string;
  /** A parent may change the setpoint (never the mode), within `limits`. */
  canChange?: boolean;
  limits?: { heat: [number, number] | null; cool: [number, number] | null; gap: number } | null;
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

  /** Puts a thermostat's new state (from a change) in place without waiting for the next read. */
  const replaceReading = useCallback((reading: ThermostatReading) => {
    setSnapshot(current => current && {
      ...current,
      thermostats: current.thermostats.map(existing => existing.key && existing.key === reading.key ? reading : existing),
    });
  }, []);

  return { snapshot, failed, reload: load, replaceReading };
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

type Change = { heat?: number; cool?: number } | { resume: true };

async function sendChange(key: string, change: Change): Promise<ThermostatReading> {
  const response = await fetch("/api/thermostats/change", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ key, ...change }),
  });
  const body = await response.json().catch(() => null) as { thermostat?: ThermostatReading; error?: string } | null;
  if (!response.ok || !body?.thermostat) throw new Error(body?.error ?? "Couldn't change the thermostat.");
  return body.thermostat;
}

const SEND_AFTER_MS = 1_200;

/**
 * − / + for the setpoint(s) the current mode uses. Taps add up locally and
 * are sent once, a moment after the last tap, so a few taps are one change.
 * The server checks the limits again; these only keep the buttons honest.
 */
function SetpointControls({ reading, onChanged }: { reading: ThermostatReading; onChanged?: (reading: ThermostatReading) => void }) {
  const step = reading.unit === "C" ? 0.5 : 1;
  const [draft, setDraft] = useState<{ heat: number | null; cool: number | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<number | null>(null);
  const latest = useRef(draft);
  latest.current = draft;

  useEffect(() => () => { if (timer.current) window.clearTimeout(timer.current); }, []);

  const limits = reading.limits;
  if (!reading.key || !reading.canChange || !limits) return null;
  const heat = draft?.heat ?? reading.heatSetpoint;
  const cool = draft?.cool ?? reading.coolSetpoint;
  const showHeat = (reading.mode === "heat" || reading.mode === "auto") && limits.heat && heat !== null;
  const showCool = (reading.mode === "cool" || reading.mode === "auto") && limits.cool && cool !== null;

  const submit = async (change: Change) => {
    setBusy(true);
    setError(null);
    try {
      const updated = await sendChange(reading.key!, change);
      setDraft(null);
      onChanged?.(updated);
    } catch (err) {
      setDraft(null);
      setError(err instanceof Error ? err.message : "Couldn't change the thermostat.");
    } finally {
      setBusy(false);
    }
  };

  const nudge = (which: "heat" | "cool", direction: 1 | -1) => {
    const range = which === "heat" ? limits.heat : limits.cool;
    const current = which === "heat" ? heat : cool;
    if (!range || current === null) return;
    let next = Math.round((current + direction * step) / step) * step;
    next = Math.min(range[1], Math.max(range[0], next));
    const proposed = { heat: which === "heat" ? next : heat, cool: which === "cool" ? next : cool };
    // In auto, heat and cool keep their gap.
    if (reading.mode === "auto" && proposed.heat !== null && proposed.cool !== null && proposed.cool - proposed.heat < limits.gap) return;
    setError(null);
    setDraft({ heat: which === "heat" ? next : draft?.heat ?? null, cool: which === "cool" ? next : draft?.cool ?? null });
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      const pending = latest.current;
      if (!pending) return;
      const change: { heat?: number; cool?: number } = {};
      if (pending.heat !== null && pending.heat !== reading.heatSetpoint) change.heat = pending.heat;
      if (pending.cool !== null && pending.cool !== reading.coolSetpoint) change.cool = pending.cool;
      if (change.heat === undefined && change.cool === undefined) {
        setDraft(null);
        return;
      }
      void submit(change);
    }, SEND_AFTER_MS);
  };

  const control = (which: "heat" | "cool", value: number, range: [number, number]) => (
    <div className="flex items-center gap-2" data-testid={`thermostat-${which}`}>
      <span className="w-10 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{which === "heat" ? "Heat" : "Cool"}</span>
      <button type="button" aria-label={`${which === "heat" ? "Heat" : "Cool"} cooler`} onClick={() => nudge(which, -1)} disabled={busy || value <= range[0]}
        className="flex h-9 w-9 items-center justify-center rounded-full border border-border bg-background text-foreground hover:bg-muted disabled:opacity-40">
        <Minus className="h-4 w-4" />
      </button>
      <span className="w-12 text-center text-lg font-semibold tabular-nums text-foreground" aria-live="polite">{degrees(value, reading.unit)}</span>
      <button type="button" aria-label={`${which === "heat" ? "Heat" : "Cool"} warmer`} onClick={() => nudge(which, 1)} disabled={busy || value >= range[1]}
        className="flex h-9 w-9 items-center justify-center rounded-full border border-border bg-background text-foreground hover:bg-muted disabled:opacity-40">
        <Plus className="h-4 w-4" />
      </button>
    </div>
  );

  const held = reading.hold === "temporary" || reading.hold === "permanent";
  return (
    <div className="mt-3 space-y-2 border-t border-border pt-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {showHeat && control("heat", heat!, limits.heat!)}
        {showCool && control("cool", cool!, limits.cool!)}
        {busy && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-label="Saving" />}
      </div>
      {held && !draft && (
        <button type="button" onClick={() => void submit({ resume: true })} disabled={busy}
          className="flex items-center gap-1.5 text-sm font-semibold text-primary hover:underline disabled:opacity-50">
          <CalendarClock className="h-4 w-4" /> Back to the schedule
        </button>
      )}
      {draft && !busy && <p className="text-xs text-muted-foreground">Sending in a moment…</p>}
      {error && <p role="alert" className="text-sm font-semibold text-destructive">{error}</p>}
    </div>
  );
}

export function ThermostatTile({ reading, onChanged }: { reading: ThermostatReading; onChanged?: (reading: ThermostatReading) => void }) {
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
      <SetpointControls reading={reading} onChanged={onChanged} />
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

/**
 * Every connected thermostat, with any problem above them. Used in Settings →
 * Thermostats and on Home. Never a tile alone on its row: three go three
 * across where there's room (`wide`, Home), and an odd last one otherwise
 * takes its row's full width.
 */
export function ThermostatList({ snapshot, onChanged, wide = false }: { snapshot: ThermostatsSnapshot; onChanged?: (reading: ThermostatReading) => void; wide?: boolean }) {
  const count = snapshot.thermostats.length;
  const threeAcross = wide && count === 3;
  return (
    <div className="space-y-3">
      {snapshot.providers.map(status => <ProblemNote key={status.provider} status={status} />)}
      {count > 0 && (
        <div className={`grid grid-cols-1 gap-3 sm:grid-cols-2 ${threeAcross ? "lg:grid-cols-3" : ""}`}>
          {snapshot.thermostats.map((reading, index) => (
            <div key={reading.key ?? `${reading.provider}-${index}`}
              className={`min-w-0 ${count % 2 === 1 && index === count - 1 ? `sm:col-span-2 ${threeAcross ? "lg:col-span-1" : ""}` : ""}`}>
              <ThermostatTile reading={reading} onChanged={onChanged} />
            </div>
          ))}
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
  const { snapshot, replaceReading } = useThermostats();
  if (!snapshot) return null;
  const connected = snapshot.providers.some(status => status.connected);
  if (!connected) return null;
  const problems = snapshot.providers.filter(status => status.problemMessage);
  if (snapshot.thermostats.length === 0 && problems.length === 0) return null;
  return (
    <section className={`space-y-2 ${className}`} aria-label="Thermostats" data-testid="home-thermostats">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold text-foreground">Thermostats</h2>
        <Link href={settingsLink("connections", "thermostats")} className="inline-flex min-h-11 items-center sm:min-h-10 rounded-lg px-1.5 text-sm font-medium text-muted-foreground hover:text-foreground">Settings</Link>
      </div>
      <ThermostatList snapshot={snapshot} onChanged={replaceReading} wide />
    </section>
  );
}
