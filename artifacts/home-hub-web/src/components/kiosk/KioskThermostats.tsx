import { FitText } from "./KioskFitText";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AlertTriangle, ChevronLeft, Thermometer, WifiOff } from "lucide-react";
import { KIOSK_TAP, KIOSK_TEXT } from "./kioskSizes";
import type { ThermostatControl } from "./kioskThermostatControl";
import { ThermostatPanel, panelMinHeight, panelMinWidth, type PanelLayout } from "./KioskThermostatPanel";

// The wall screen's thermostats: a glance (the "main" one on Home's tile row,
// KioskThermostatTile.tsx), a view with every thermostat including the cabin,
// and an alert banner. Styled like a thermostat's own display (a dark panel, a
// big thin temperature), inspired by one, never its logo or artwork.
// GET /api/kiosk/thermostats serves the server's cache (never a provider call).
// While an exit PIN is set, a thermostat HomeHub could change carries an
// opaque key and a range: the view then shows − / + and "Set 70°", which asks
// for the PIN each time (KioskThermostatPin.tsx, POST
// /api/kiosk/thermostats/change, owner's yes 2026-12-15). Never by voice.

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
  /** Only while an exit PIN is set and this one can be changed: the opaque key and the − / + range. */
  key?: string;
  control?: ThermostatControl;
}

export interface KioskThermostatAlert { name: string; place: string; kind: KioskAlertKind; temperature: number | null; unit: "F" | "C" }

/** `needsParent`: a thermostat service stopped accepting HomeHub's sign-in (just a yes/no; missing from older servers). */
export interface KioskThermostatsData { thermostats: KioskThermostat[]; alerts: KioskThermostatAlert[]; needsParent?: boolean }

const EMPTY: KioskThermostatsData = { thermostats: [], alerts: [] };
const RELOAD_EVENT = "homehub:kiosk-thermostats-reload";

/** After a change at the screen: every useKioskThermostats asks again (the server's cache already holds the change). */
export function reloadKioskThermostats(): void {
  window.dispatchEvent(new Event(RELOAD_EVENT));
}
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
  useEffect(() => {
    window.addEventListener(RELOAD_EVENT, reload);
    return () => window.removeEventListener(RELOAD_EVENT, reload);
  }, [reload]);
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
      <FitText className={`min-w-0 flex-1 ${KIOSK_TEXT.row}`} min={0.75}>{first ? alertSentence(first) : NEEDS_PARENT_LINE}</FitText>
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

/** Text written straight on the photo (the view's title and footnote): the same as Kiosk's ON_PHOTO. */
const ON_PHOTO = "text-white [text-shadow:0_2px_16px_rgb(0_0_0/0.45)]";
const GAP = 12;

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
 * How to lay out the panels in a box: the roomy "tall" panel (the temperature
 * centred above its controls) in as few columns as fit (at least two on a
 * landscape screen with more than one), else "row" panels (temperature on the
 * left, controls on the right), else "compact" rows. Every panel's height is
 * what its own content needs, so nothing is ever squeezed into clipping.
 */
export function thermostatGrid(list: KioskThermostat[], box: { width: number; height: number }, landscape: boolean): { columns: number; rows: number; layout: PanelLayout } {
  const count = Math.max(1, list.length);
  const most = Math.min(count, 4);
  const fits = (layout: PanelLayout, columns: number) => {
    const rows = Math.ceil(count / columns);
    const width = (box.width - GAP * (columns - 1)) / columns;
    const height = (box.height - GAP * (rows - 1)) / rows;
    return list.every(t => width >= panelMinWidth(t, layout) && height >= panelMinHeight(t, layout));
  };
  const start = landscape && count > 1 ? Math.min(2, most) : 1;
  if (box.width === 0) return { columns: start, rows: Math.ceil(count / start), layout: "tall" };
  // On a landscape screen up to three sit in one row (a lone third under two looks unfinished on a wide screen).
  if (landscape && count > 1 && count <= 3 && fits("tall", count)) return { columns: count, rows: 1, layout: "tall" };
  for (const layout of ["tall", "row", "line", "compact"] as const) {
    for (let columns = layout === "tall" ? start : 1; columns <= most; columns++) {
      if (fits(layout, columns)) return { columns, rows: Math.ceil(count / columns), layout };
    }
  }
  const columns = Math.max(1, Math.min(most, Math.floor((box.width + GAP) / (280 + GAP))));
  return { columns, rows: Math.ceil(count / columns), layout: "compact" };
}

/**
 * Every thermostat (Home first, then the cabin), as dark display panels that
 * always fit the space they're given. At most 8 come from the server. Nothing
 * scrolls. A panel with a control (an exit PIN is set) has − / + for its
 * setpoint and asks for the PIN before anything is changed.
 */
export function KioskThermostatsView({ data, onBack, glass = "bg-white/60 backdrop-blur-xl dark:bg-black/40" }: { data: KioskThermostatsData; onBack?: () => void; glass?: string }) {
  const list = data.thermostats;
  const landscape = useLandscape();
  const [gridRef, box] = useBox<HTMLDivElement>();
  const { columns, rows, layout } = thermostatGrid(list, box, landscape);
  const ages = list.map(t => t.asOf).filter((iso): iso is string => !!iso).sort();
  const asOf = ageText(ages[0] ?? null);
  const anyControl = list.some(t => t.control && t.key);
  // A lone panel on a wide screen stays a sensible width, centred, not a wide strip.
  const lone = list.length === 1 && layout === "tall" && box.width > 640;
  const columnWidth = lone ? Math.min(box.width, 576) : (box.width - GAP * (columns - 1)) / columns;
  // Rows never stretch far past what they hold: a tall panel about as tall as it is wide, the one-line ones half again their height.
  const neededHeight = Math.max(...list.map(t => panelMinHeight(t, layout)));
  const rowCap = box.width === 0 ? "1fr"
    : `${Math.round(layout === "tall" ? Math.max(columnWidth * 1.05, neededHeight) : neededHeight * 1.5)}px`;
  // One panel left over on the last row (three in two columns) sits centred under the others, a column wide.
  const orphan: React.CSSProperties | null = columns > 1 && list.length % columns === 1
    ? { gridColumn: "1 / -1", justifySelf: "center", width: `calc((100% - ${GAP * (columns - 1)}px) / ${columns})` }
    : null;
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
          <Thermometer className="h-5 w-5 shrink-0" /> <span>Thermostats</span>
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
          className={`grid min-h-0 flex-1 ${lone ? "justify-center" : ""}`}
          style={{
            gap: GAP,
            gridTemplateColumns: lone ? "minmax(0, 36rem)" : `repeat(${columns}, minmax(0, 1fr))`,
            // Panels never stretch into a wall of empty dark: a tall panel at most about as tall as it is wide
            // (a wide monitor), the rows centred with the photo around them.
            gridTemplateRows: `repeat(${rows}, minmax(0, ${rowCap}))`,
            alignContent: "center",
          }}
        >
          {list.map((t, index) => (
            <ThermostatPanel key={t.key ?? `${t.place}-${t.name}-${index}`} t={t} layout={layout}
              place={orphan && index === list.length - 1 ? orphan : undefined} />
          ))}
        </div>
      )}
      {list.length > 0 && (
        <p className={`shrink-0 ${KIOSK_TEXT.meta} ${ON_PHOTO} text-white/90`}>
          {anyControl && layout !== "compact" ? "Changes need the parent PIN and last until the next schedule." : "Change the temperature in the HomeHub app."}
        </p>
      )}
    </div>
  );
}
