import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, ChevronLeft, Droplets, Flame, Snowflake, Thermometer, WifiOff } from "lucide-react";
import { KIOSK_TAP, KIOSK_TEXT } from "./kioskSizes";

// The wall screen's thermostats: a glance (the "main" one on Home's tile row),
// a view with every thermostat including the cabin, and an alert banner.
// READ-ONLY. It talks only to GET /api/kiosk/thermostats, which serves the
// server's cache (never a provider call) and holds no keys, ids or tokens.
// Changing the temperature happens in the signed-in app only.

export type KioskAlertKind = "low" | "high" | "offline";

export interface KioskThermostat {
  name: string;
  place: string;
  temperature: number | null;
  unit: "F" | "C";
  mode: "heat" | "cool" | "auto" | "off" | "other" | string;
  heatSetpoint: number | null;
  coolSetpoint: number | null;
  running: "heating" | "cooling" | "idle" | null;
  humidity: number | null;
  online: boolean;
  /** The one Settings → Thermostats picked for the wall screen (else the first at Home). */
  main: boolean;
  alert: KioskAlertKind | null;
  asOf: string | null;
}

export interface KioskThermostatAlert { name: string; place: string; kind: KioskAlertKind; temperature: number | null; unit: "F" | "C" }

export interface KioskThermostatsData { thermostats: KioskThermostat[]; alerts: KioskThermostatAlert[] }

const EMPTY: KioskThermostatsData = { thermostats: [], alerts: [] };
const POLL_MS = 5 * 60_000;
const RETRY_MS = 60_000;

/** Polls the wall screen's thermostats every 5 minutes. `data.thermostats` is empty when none is connected: hide the tile. */
export function useKioskThermostats(): { data: KioskThermostatsData; reload: () => void } {
  const [data, setData] = useState<KioskThermostatsData>(EMPTY);
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    let cancelled = false;
    let timer = 0;
    const load = async () => {
      let ok = false;
      try {
        const response = await fetch("/api/kiosk/thermostats", { cache: "no-store" });
        if (response.ok) {
          const body = await response.json() as KioskThermostatsData;
          if (!cancelled && Array.isArray(body.thermostats) && Array.isArray(body.alerts)) {
            setData(body);
            ok = true;
          }
        } else if (response.status === 401 && !cancelled) {
          setData(EMPTY);
        }
      } catch {
        // Keep what's shown; the next poll tries again.
      }
      if (!cancelled) timer = window.setTimeout(() => void load(), ok ? POLL_MS : RETRY_MS);
    };
    void load();
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [nonce]);
  const reload = useCallback(() => setNonce(value => value + 1), []);
  return { data, reload };
}

export function kioskDegrees(value: number | null, unit: "F" | "C"): string {
  if (value === null) return "–";
  return `${unit === "C" ? Math.round(value * 2) / 2 : Math.round(value)}°`;
}

/** "Heating to 70°", "Cooling to 74°", "Auto 66–74°", "Off", "Holding 68°". */
export function kioskTargetLabel(t: Pick<KioskThermostat, "mode" | "heatSetpoint" | "coolSetpoint" | "running" | "unit">): string {
  const heat = kioskDegrees(t.heatSetpoint, t.unit);
  const cool = kioskDegrees(t.coolSetpoint, t.unit);
  if (t.mode === "off") return "Off";
  if (t.mode === "heat") return t.running === "heating" ? `Heating to ${heat}` : `Heat ${heat}`;
  if (t.mode === "cool") return t.running === "cooling" ? `Cooling to ${cool}` : `Cool ${cool}`;
  if (t.mode === "auto") {
    if (t.running === "heating") return `Heating to ${heat}`;
    if (t.running === "cooling") return `Cooling to ${cool}`;
    return `Auto ${heat}–${cool}`;
  }
  return "Set at the thermostat";
}

/** For the one-click tile on Home: the main thermostat's temperature and what it's doing. Null when none is connected. */
export function formatMainTemp(data: KioskThermostatsData): { temperature: string; detail: string; name: string; alert: boolean } | null {
  const main = data.thermostats.find(t => t.main) ?? data.thermostats[0];
  if (!main) return null;
  return {
    temperature: main.online ? kioskDegrees(main.temperature, main.unit) : "–",
    detail: main.online ? kioskTargetLabel(main) : "Not reporting",
    name: main.name,
    alert: data.alerts.length > 0,
  };
}

export function alertSentence(alert: KioskThermostatAlert): string {
  const where = `${alert.place} · ${alert.name}`;
  if (alert.kind === "offline") return `${where} isn't reporting`;
  const temp = kioskDegrees(alert.temperature, alert.unit);
  return alert.kind === "low" ? `${where} is down to ${temp}` : `${where} is up to ${temp}`;
}

/** One line across the screen: the most urgent alert (cold first). Tap opens the thermostats. */
export function KioskThermostatAlertBanner({ alerts, onOpen }: { alerts: KioskThermostatAlert[]; onOpen?: () => void }) {
  if (alerts.length === 0) return null;
  const order: KioskAlertKind[] = ["low", "high", "offline"];
  const first = [...alerts].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))[0];
  const more = alerts.length - 1;
  return (
    <button
      type="button"
      onClick={onOpen}
      role="alert"
      style={{ minHeight: KIOSK_TAP }}
      className="flex w-full min-w-0 items-center gap-3 rounded-2xl bg-red-600 px-4 text-left text-white shadow-lg active:scale-[0.99]"
      data-testid="kiosk-thermostat-alert"
    >
      {first.kind === "offline" ? <WifiOff className="h-6 w-6 shrink-0" /> : <AlertTriangle className="h-6 w-6 shrink-0" />}
      <span className={`min-w-0 flex-1 truncate ${KIOSK_TEXT.row}`}>{alertSentence(first)}</span>
      {more > 0 && <span className={`shrink-0 ${KIOSK_TEXT.meta} text-white/85`}>+{more} more</span>}
    </button>
  );
}

function ageText(iso: string | null): string | null {
  if (!iso) return null;
  const minutes = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 60_000));
  if (!Number.isFinite(minutes)) return null;
  if (minutes < 2) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  return `${Math.round(minutes / 60)} hr ago`;
}

function RunningIcon({ running }: { running: KioskThermostat["running"] }) {
  if (running === "heating") return <Flame className="h-5 w-5 shrink-0 text-orange-500" aria-label="Heating" />;
  if (running === "cooling") return <Snowflake className="h-5 w-5 shrink-0 text-sky-500" aria-label="Cooling" />;
  return null;
}

function ThermostatCard({ t, glass }: { t: KioskThermostat; glass: string }) {
  const alert = t.alert !== null;
  return (
    <div
      className={`flex min-h-0 min-w-0 items-center gap-4 overflow-hidden rounded-3xl px-5 py-3 ${glass} ${alert ? "ring-4 ring-red-500/80" : ""}`}
      data-testid="kiosk-thermostat"
    >
      <div className="flex shrink-0 flex-col items-center">
        <span className={`font-serif text-[clamp(2.25rem,5.5vh,3.5rem)] font-semibold leading-none tabular-nums ${alert ? "text-red-600 dark:text-red-400" : "text-foreground"}`}>
          {t.online ? kioskDegrees(t.temperature, t.unit) : "–"}
        </span>
      </div>
      <div className="min-w-0 flex-1">
        <p className={`truncate ${KIOSK_TEXT.label} text-muted-foreground`}>{t.place}{t.main ? " · Main" : ""}</p>
        <p className={`truncate ${KIOSK_TEXT.row} leading-tight text-foreground`}>{t.name}</p>
        <p className={`flex min-w-0 items-center gap-1.5 ${KIOSK_TEXT.meta} text-muted-foreground`}>
          {!t.online ? <><WifiOff className="h-4 w-4 shrink-0" /><span className="truncate">Not reporting</span></> : (
            <>
              <RunningIcon running={t.running} />
              <span className="truncate">{kioskTargetLabel(t)}</span>
              {t.humidity !== null && <><Droplets className="ml-2 h-4 w-4 shrink-0" /><span className="shrink-0">{t.humidity}%</span></>}
            </>
          )}
        </p>
      </div>
    </div>
  );
}

/**
 * Every thermostat (Home first, then the cabin), as cards that always fit the
 * screen: one column on a portrait screen, two side by side otherwise, and the
 * cards share the height. At most 8 come from the server. Nothing scrolls and
 * nothing here can change a thermostat.
 */
function useLandscape(): boolean {
  const query = "(orientation: landscape)";
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const list = window.matchMedia(query);
    const update = () => setMatches(list.matches);
    list.addEventListener("change", update);
    return () => list.removeEventListener("change", update);
  }, []);
  return matches;
}

export function KioskThermostatsView({ data, onBack, glass = "bg-white/60 backdrop-blur-xl dark:bg-black/40" }: { data: KioskThermostatsData; onBack?: () => void; glass?: string }) {
  const list = data.thermostats;
  const landscape = useLandscape();
  const columns = landscape && list.length > 1 ? 2 : 1;
  // Cards share the height, but never grow past a third (landscape) or a quarter (portrait) of it.
  const rows = Math.max(Math.ceil(list.length / columns), landscape ? 3 : 4);
  const ages = list.map(t => t.asOf).filter((iso): iso is string => !!iso).sort();
  const asOf = ageText(ages[0] ?? null);
  return (
    <div className="flex h-full min-h-0 w-full flex-col gap-3" data-testid="kiosk-thermostats">
      <div className="flex shrink-0 items-center gap-3">
        {onBack && (
          <button type="button" onClick={onBack} style={{ minHeight: KIOSK_TAP, minWidth: KIOSK_TAP }}
            className={`flex items-center justify-center gap-1 rounded-2xl px-3 ${glass} ${KIOSK_TEXT.button}`} aria-label="Back">
            <ChevronLeft className="h-6 w-6" /> Back
          </button>
        )}
        <h2 className={`flex min-w-0 flex-1 items-center gap-2 ${KIOSK_TEXT.label} text-foreground`}>
          <Thermometer className="h-5 w-5 shrink-0" /> <span className="truncate">Thermostats</span>
        </h2>
        {asOf && <span className={`shrink-0 ${KIOSK_TEXT.meta} text-muted-foreground`}>Updated {asOf}</span>}
      </div>
      {data.alerts.length > 0 && <div className="shrink-0"><KioskThermostatAlertBanner alerts={data.alerts} /></div>}
      {list.length === 0 ? (
        <p className={`${KIOSK_TEXT.body} text-muted-foreground`}>No thermostats yet. A parent can connect them in the HomeHub app.</p>
      ) : (
        <div
          className="grid min-h-0 flex-1 gap-3"
          style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))` }}
        >
          {list.map((t, index) => <ThermostatCard key={`${t.place}-${t.name}-${index}`} t={t} glass={glass} />)}
        </div>
      )}
      <p className={`shrink-0 ${KIOSK_TEXT.meta} text-muted-foreground`}>Change the temperature in the HomeHub app.</p>
    </div>
  );
}
