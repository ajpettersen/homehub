import { useCallback, useEffect, useState } from "react";
import { Link } from "wouter";
import { AlertTriangle, BatteryLow, DoorOpen, Droplets, Flame, ShieldAlert, ShieldCheck, ShieldOff, Thermometer, WifiOff, Wrench } from "lucide-react";
import { settingsLink } from "@/lib/settingsLinks";

/** Read-only. HomeHub never arms or disarms the security system. */
export type SecurityState = "off" | "home" | "away" | "arming" | "entry_delay" | "alarm" | "unknown";
export type SecurityAlertKind = "alarm" | "open" | "leak" | "temperature" | "smoke" | "co" | "low_battery" | "offline" | "tamper" | "malfunction";

export interface SecuritySystem {
  place: string;
  state: SecurityState;
  alarming: boolean;
  alerts: { kind: SecurityAlertKind; name: string }[];
  temperatures: { name: string; degrees: number }[];
}

export interface SecuritySnapshot {
  connected: boolean;
  systems: SecuritySystem[];
  problem: string | null;
  problemMessage: string | null;
  readAt: string | null;
}

const REFRESH_MS = 2 * 60_000;

export function useCabinSecurity() {
  const [snapshot, setSnapshot] = useState<SecuritySnapshot | null>(null);
  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/security", { cache: "no-store" });
      if (!response.ok) throw new Error();
      setSnapshot(await response.json() as SecuritySnapshot);
    } catch {
      // Keep whatever was shown; the next poll tries again.
    }
  }, []);
  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), REFRESH_MS);
    return () => window.clearInterval(timer);
  }, [load]);
  return { snapshot, reload: load };
}

const STATE_LABEL: Record<SecurityState, string> = {
  off: "Off (disarmed)",
  home: "Armed: Home",
  away: "Armed: Away",
  arming: "Arming…",
  entry_delay: "Someone came in: entry delay",
  alarm: "ALARM",
  unknown: "Status unknown",
};

const ALERT_LABEL: Record<SecurityAlertKind, string> = {
  alarm: "The alarm is going off",
  open: "is open",
  leak: "detects water",
  temperature: "is outside its temperature range",
  smoke: "detects smoke",
  co: "detects carbon monoxide",
  low_battery: "has a low battery",
  offline: "is offline",
  tamper: "was tampered with",
  malfunction: "is malfunctioning",
};

const URGENT = new Set<SecurityAlertKind>(["alarm", "leak", "temperature", "smoke", "co"]);

function AlertIcon({ kind }: { kind: SecurityAlertKind }) {
  const className = "h-4 w-4 shrink-0";
  switch (kind) {
    case "alarm": return <ShieldAlert className={className} />;
    case "open": return <DoorOpen className={className} />;
    case "leak": return <Droplets className={className} />;
    case "temperature": return <Thermometer className={className} />;
    case "smoke": case "co": return <Flame className={className} />;
    case "low_battery": return <BatteryLow className={className} />;
    case "offline": return <WifiOff className={className} />;
    default: return <Wrench className={className} />;
  }
}

export function alertText(alert: { kind: SecurityAlertKind; name: string }): string {
  return alert.kind === "alarm" ? ALERT_LABEL.alarm : `${alert.name} ${ALERT_LABEL[alert.kind]}`;
}

function age(iso: string | null): string | null {
  if (!iso) return null;
  const minutes = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
  if (!Number.isFinite(minutes)) return null;
  return minutes < 1 ? "just now" : minutes < 60 ? `${minutes} min ago` : `${Math.round(minutes / 60)} hr ago`;
}

export function SecuritySystemCard({ system, readAt }: { system: SecuritySystem; readAt: string | null }) {
  const urgent = system.alarming || system.alerts.some(alert => URGENT.has(alert.kind));
  const armed = system.state === "home" || system.state === "away";
  const Icon = urgent ? ShieldAlert : armed ? ShieldCheck : ShieldOff;
  const when = age(readAt);
  return (
    <div
      className={`rounded-2xl border p-4 shadow-sm ${urgent ? "border-destructive/50 bg-destructive/10" : "border-border bg-card"}`}
      data-testid="security-system"
      role={urgent ? "alert" : undefined}
    >
      <div className="flex items-start gap-3">
        <Icon className={`mt-0.5 h-6 w-6 shrink-0 ${urgent ? "text-destructive" : armed ? "text-emerald-600 dark:text-emerald-400" : "text-muted-foreground"}`} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-[11px] font-bold uppercase tracking-[.13em] text-muted-foreground">{system.place} · SimpliSafe</p>
          <p className={`text-lg font-semibold ${urgent ? "text-destructive" : "text-foreground"}`}>{STATE_LABEL[system.state]}</p>
          {system.alerts.length > 0 && (
            <ul className="mt-2 space-y-1">
              {system.alerts.map((alert, index) => (
                <li key={index} className={`flex items-center gap-2 text-sm ${URGENT.has(alert.kind) ? "font-semibold text-destructive" : "text-muted-foreground"}`}>
                  <AlertIcon kind={alert.kind} /> <span className="truncate">{alertText(alert)}</span>
                </li>
              ))}
            </ul>
          )}
          {system.temperatures.length > 0 && (
            <p className="mt-2 text-sm text-muted-foreground">
              {system.temperatures.map(reading => `${reading.name} ${reading.degrees}°F`).join(" · ")}
            </p>
          )}
          {when && <p className="mt-2 text-xs text-muted-foreground">Updated {when}. Arm or disarm in the SimpliSafe app.</p>}
        </div>
      </div>
    </div>
  );
}

export function SecurityList({ snapshot }: { snapshot: SecuritySnapshot }) {
  return (
    <div className="space-y-3">
      {snapshot.problemMessage && (
        <p className="flex items-start gap-2 rounded-xl bg-amber-500/10 px-4 py-3 text-sm font-semibold text-amber-800 dark:text-amber-300" role="status">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{snapshot.problemMessage}{snapshot.systems.length > 0 && snapshot.readAt ? " Showing the last status SimpliSafe gave." : ""}</span>
        </p>
      )}
      {snapshot.systems.map((system, index) => <SecuritySystemCard key={index} system={system} readAt={snapshot.readAt} />)}
    </div>
  );
}

/** Home page: the cabin's security status, only once SimpliSafe is connected. Read-only. */
export function HomeCabinSecurity({ className = "" }: { className?: string }) {
  const { snapshot } = useCabinSecurity();
  if (!snapshot?.connected) return null;
  if (snapshot.systems.length === 0 && !snapshot.problemMessage) return null;
  return (
    <section className={`space-y-2 ${className}`} aria-label="Security" data-testid="home-security">
      <div className="flex items-center justify-between">
        <h2 className="flex items-center gap-2 text-lg font-semibold text-foreground">
          <ShieldCheck className="h-4 w-4 text-primary" /> Security
        </h2>
        <Link href={settingsLink("connections", "security")} className="inline-flex min-h-10 items-center rounded-lg px-1.5 text-sm font-medium text-muted-foreground hover:text-foreground">Settings</Link>
      </div>
      <SecurityList snapshot={snapshot} />
    </section>
  );
}
