import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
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

/** `needsParent`: a thermostat service stopped accepting HomeHub's sign-in (just a yes/no; missing from older servers). */
export interface KioskThermostatsData { thermostats: KioskThermostat[]; alerts: KioskThermostatAlert[]; needsParent?: boolean }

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
/** The thermostat for Home's tile: the one picked in Settings (the server marks it `main`), else the first. Null when none is connected. */
export function mainThermostat(data: KioskThermostatsData): KioskThermostat | null {
  return data.thermostats.find(t => t.main) ?? data.thermostats[0] ?? null;
}

/** Home's tile in two parts: the big number ("68°") and a small status line ("Heating to 70°"). */
export function formatMainTemp(t: KioskThermostat): { temp: string; status: string } {
  return {
    temp: t.online ? kioskDegrees(t.temperature, t.unit) : "–",
    status: t.online ? kioskTargetLabel(t) : "Not reporting",
  };
}

export function alertSentence(alert: KioskThermostatAlert): string {
  const where = `${alert.place} · ${alert.name}`;
  if (alert.kind === "offline") return `${where} isn't reporting`;
  const temp = kioskDegrees(alert.temperature, alert.unit);
  return alert.kind === "low" ? `${where} is down to ${temp}` : `${where} is up to ${temp}`;
}

/** One line across the screen: the most urgent alert (cold first). Tap opens the thermostats. */
export const NEEDS_PARENT_LINE = "Thermostats need a parent to reconnect them in HomeHub";

export function KioskThermostatAlertBanner({ alerts, needsParent = false, onOpen }: { alerts: KioskThermostatAlert[]; needsParent?: boolean; onOpen?: () => void }) {
  if (alerts.length === 0 && !needsParent) return null;
  const order: KioskAlertKind[] = ["low", "high", "offline"];
  // A temperature problem comes first; the sign-in line (no service name) after.
  const first = alerts.length > 0 ? [...alerts].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))[0] : null;
  const more = alerts.length - 1 + (needsParent && first ? 1 : 0);
  return (
    <button
      type="button"
      onClick={onOpen}
      role="alert"
      style={{ minHeight: KIOSK_TAP }}
      className="flex w-full min-w-0 items-center gap-3 rounded-2xl bg-red-600 px-4 text-left text-white shadow-lg active:scale-[0.99]"
      data-testid="kiosk-thermostat-alert"
    >
      {!first || first.kind === "offline" ? <WifiOff className="h-6 w-6 shrink-0" /> : <AlertTriangle className="h-6 w-6 shrink-0" />}
      <span className={`min-w-0 flex-1 truncate ${KIOSK_TEXT.row}`}>{first ? alertSentence(first) : NEEDS_PARENT_LINE}</span>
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

/** Text written straight on the photo (the view's title and footnote): the same as Kiosk's ON_PHOTO. */
const ON_PHOTO = "text-white [text-shadow:0_2px_16px_rgb(0_0_0/0.45)]";

/**
 * Card sizes. "normal" is three lines (place, name, what it's doing) beside a
 * big temperature; "compact" folds the place into the name's line, for when
 * height runs out (8 thermostats on a short window or a small portrait screen).
 * Heights are what the card's content needs plus its padding, so a card is
 * never squeezed into clipping.
 */
const CARD = {
  normal: { minHeight: 92, minWidth: 330 },
  compact: { minHeight: 64, minWidth: 280 },
  /** Taller than this is empty glass: the rows stop growing and the photo shows below. */
  tallest: 140,
} as const;
const GAP = 12;
type Density = "normal" | "compact";

function ThermostatCard({ t, glass, density }: { t: KioskThermostat; glass: string; density: Density }) {
  const alert = t.alert !== null;
  const compact = density === "compact";
  // Compact cards keep the place (two rooms can share a name) but not "Main", so the name has room.
  const where = `${t.place}${t.main && !compact ? " · Main" : ""}`;
  return (
    <div
      className={`flex min-h-0 min-w-0 items-center overflow-hidden rounded-3xl ${compact ? "gap-3 px-4 py-2" : "gap-4 px-5 py-3"} ${glass} ${alert ? "ring-4 ring-red-500/80" : ""}`}
      data-testid="kiosk-thermostat"
    >
      {/* A minimum width, so the names line up from card to card ("8°" and "104°" alike); "20.5°" may push it wider. */}
      <span className={`shrink-0 text-center min-w-[2.6em] font-serif font-semibold leading-none tabular-nums ${compact ? "text-4xl" : "text-[clamp(2.25rem,5.5vh,3.5rem)]"} ${alert ? "text-red-600 dark:text-red-400" : "text-foreground"}`}>
        {t.online ? kioskDegrees(t.temperature, t.unit) : "–"}
      </span>
      <div className="min-w-0 flex-1">
        {compact ? (
          // The place gets at most ~half the line, so a long one can't hide the name.
          <p className={`flex min-w-0 ${KIOSK_TEXT.rowCompact} leading-tight text-foreground`}>
            <span className="max-w-[45%] shrink-0 truncate text-muted-foreground">{where}</span>
            <span className="shrink-0 whitespace-pre text-muted-foreground"> · </span>
            <span className="min-w-0 flex-1 truncate">{t.name}</span>
          </p>
        ) : (
          <>
            <p className={`truncate ${KIOSK_TEXT.label} text-muted-foreground`}>{where}</p>
            <p className={`truncate ${KIOSK_TEXT.row} leading-tight text-foreground`}>{t.name}</p>
          </>
        )}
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

/** The grid's own box (it takes whatever height the screen leaves it, never its content's). */
function useBox<T extends HTMLElement>(): [React.RefObject<T | null>, { width: number; height: number }] {
  const ref = useRef<T | null>(null);
  const [box, setBox] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const read = () => setBox(current => {
      const width = Math.round(element.clientWidth);
      const height = Math.round(element.clientHeight);
      return current.width === width && current.height === height ? current : { width, height };
    });
    read();
    const observer = new ResizeObserver(read);
    observer.observe(element);
    return () => observer.disconnect();
  });
  return [ref, box];
}

/**
 * How to lay out `count` cards in a box: the fewest columns (at least two on a
 * landscape screen) at the roomier size that fits, else the compact size, else
 * as many columns as the width allows. Cards share the height, but never grow
 * past CARD.tallest.
 */
function gridLayout(count: number, box: { width: number; height: number }, landscape: boolean): { columns: number; rows: number; density: Density } {
  const preferred = landscape && box.width >= 2 * CARD.normal.minWidth + GAP ? 2 : 1;
  const fits = (density: Density, columns: number) => {
    const rows = Math.ceil(count / columns);
    const width = (box.width - GAP * (columns - 1)) / columns;
    const height = (box.height - GAP * (rows - 1)) / rows;
    return width >= CARD[density].minWidth && height >= CARD[density].minHeight;
  };
  // A lone card on a landscape screen still takes half the width, not a wide strip of empty glass.
  const most = Math.max(preferred, Math.min(count, 4));
  const pick = (): { columns: number; density: Density } => {
    if (box.width === 0) return { columns: preferred, density: "normal" };
    for (const density of ["normal", "compact"] as const) {
      for (let columns = preferred; columns <= most; columns++) {
        if (fits(density, columns)) return { columns, density };
      }
    }
    const columns = Math.max(1, Math.min(most, Math.floor((box.width + GAP) / (CARD.compact.minWidth + GAP))));
    return { columns, density: "compact" };
  };
  const { columns, density } = pick();
  const roomFor = Math.ceil((box.height + GAP) / (CARD.tallest + GAP));
  return { columns, density, rows: Math.max(Math.ceil(count / columns), roomFor, 1) };
}

/**
 * Every thermostat (Home first, then the cabin), as cards that always fit the
 * space they're given: one column on a portrait screen, two side by side
 * otherwise, more columns or slimmer cards when height runs out. At most 8 come
 * from the server. Nothing scrolls and nothing here can change a thermostat.
 */
export function KioskThermostatsView({ data, onBack, glass = "bg-white/60 backdrop-blur-xl dark:bg-black/40" }: { data: KioskThermostatsData; onBack?: () => void; glass?: string }) {
  const list = data.thermostats;
  const landscape = useLandscape();
  const [gridRef, box] = useBox<HTMLDivElement>();
  const { columns, rows, density } = gridLayout(list.length, box, landscape);
  const ages = list.map(t => t.asOf).filter((iso): iso is string => !!iso).sort();
  const asOf = ageText(ages[0] ?? null);
  return (
    <div className="flex h-full min-h-0 w-full flex-col gap-3" data-testid="kiosk-thermostats">
      <div className="flex shrink-0 items-center gap-3">
        {onBack && (
          <button type="button" onClick={onBack} style={{ minHeight: KIOSK_TAP, minWidth: KIOSK_TAP }}
            className={`flex shrink-0 items-center justify-center gap-1 rounded-2xl px-4 ${glass} ${KIOSK_TEXT.button}`} aria-label="Back">
            <ChevronLeft className="h-6 w-6" /> Back
          </button>
        )}
        <h2 className={`flex min-w-0 flex-1 items-center gap-2 ${KIOSK_TEXT.label} ${ON_PHOTO}`}>
          <Thermometer className="h-5 w-5 shrink-0" /> <span className="truncate">Thermostats</span>
        </h2>
        {asOf && <span className={`shrink-0 ${KIOSK_TEXT.meta} ${ON_PHOTO} text-white/90`}>Updated {asOf}</span>}
      </div>
      {/* Here each gets its own line, so Home's "+1 more" is spelled out. */}
      {data.alerts.length > 0 && <div className="shrink-0"><KioskThermostatAlertBanner alerts={data.alerts} /></div>}
      {data.needsParent && <div className="shrink-0"><KioskThermostatAlertBanner alerts={[]} needsParent /></div>}
      {list.length === 0 ? (
        <p className={`shrink-0 rounded-3xl px-5 py-4 ${glass} ${KIOSK_TEXT.body} text-muted-foreground`}>No thermostats yet. A parent can connect them in the HomeHub app.</p>
      ) : (
        <div
          ref={gridRef}
          className="grid min-h-0 flex-1"
          style={{ gap: GAP, gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))` }}
        >
          {list.map((t, index) => <ThermostatCard key={`${t.place}-${t.name}-${index}`} t={t} glass={glass} density={density} />)}
        </div>
      )}
      {list.length > 0 && <p className={`shrink-0 truncate ${KIOSK_TEXT.meta} ${ON_PHOTO} text-white/90`}>Change the temperature in the HomeHub app.</p>}
    </div>
  );
}
