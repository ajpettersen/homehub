// Home's thermostat tile: the main thermostat only, as a small dark display
// (a big thin temperature, humidity clearly under it, what it's doing small). A tap opens every thermostat (KioskThermostatsView), where
// a parent can change one with the PIN. Nothing on the tile changes anything.

import { FitText } from "./KioskFitText";
import { Droplets, Flame, Snowflake } from "lucide-react";
import type { TileSize } from "./KioskHomeTiles";
import { formatMainTemp, mainThermostat, type KioskThermostat, type KioskThermostatsData } from "./KioskThermostats";
import { THERMOSTAT_PANEL, panelRing } from "./KioskThermostatPanel";
import { modeWord, runningWord, setpointLabel, setpointsFor } from "./kioskThermostatControl";

/** "Heat to 68", "Heat to 66 · Cool to 74", "Off"; offline: "Not reporting". */
export function tileSetpoints(t: KioskThermostat): string {
  if (!t.online) return "Not reporting";
  const kinds = setpointsFor(t.mode);
  if (kinds.length === 0) return modeWord(t.mode);
  return kinds.map(kind => setpointLabel(kind, kind === "heat" ? t.heatSetpoint : t.coolSetpoint, t.unit)).join(" · ");
}

/** What it's doing, in a few words: "Heating · Heat to 68", "Hold · Cool to 74", "Off", "Not reporting". */
function StatusLine({ t, className = "" }: { t: KioskThermostat; className?: string }) {
  const running = t.online ? runningWord(t.running) : null;
  const heating = t.running === "heating";
  const held = t.online && t.control?.held === true;
  return (
    <span className={`flex min-w-0 max-w-full items-center justify-center gap-1 ${running ? (heating ? "text-orange-300" : "text-sky-300") : "text-white/75"} ${className}`}>
      {running && (heating ? <Flame className="h-4 w-4 shrink-0" aria-hidden /> : <Snowflake className="h-4 w-4 shrink-0" aria-hidden />)}
      <FitText min={0.75}>{[running, held ? "Hold" : null, tileSetpoints(t)].filter(Boolean).join(" · ")}</FitText>
    </span>
  );
}

/** Humidity, clearly, the way a thermostat shows it under the temperature. */
function HumidityLine({ t, className = "" }: { t: KioskThermostat; className?: string }) {
  if (t.humidity === null || !t.online) return null;
  return (
    <span className={`flex shrink-0 items-center justify-center gap-1.5 tabular-nums text-sky-200 ${className}`}>
      <Droplets className="h-[0.95em] w-[0.95em] shrink-0" aria-hidden /><span>{t.humidity}%</span><span className="sr-only"> humidity</span>
    </span>
  );
}

/**
 * Home's thermostat tile: only the main thermostat (Settings → Thermostats'
 * pick, else the first at Home), like the thermostat on the wall: a big
 * temperature, humidity under it, and what it's doing in small type. Every
 * other thermostat, named, is a tap away (the owner's ask, 2026-12-16).
 */
export function TemperatureTile({ size, data, onOpen }: {
  size: TileSize; glass?: string; tone?: string; data: KioskThermostatsData; onOpen: () => void;
}) {
  const main = mainThermostat(data);
  if (!main) return null;
  const { temp, status } = formatMainTemp(main);
  const label = main.name === main.place || !main.name ? main.place : main.name;
  const alert = main.alert !== null;
  const count = data.thermostats.length;
  const shell = `${THERMOSTAT_PANEL} ${panelRing(alert)} flex h-full w-full min-w-0 overflow-hidden text-left active:opacity-85`;
  const humidity = main.humidity !== null && main.online ? `, humidity ${main.humidity}%` : "";
  const aria = `${label} ${temp}${humidity}, ${status}. ${count > 1 ? `All ${count} thermostats` : "Thermostat"}`;
  const tempClass = `font-extralight leading-none tabular-nums tracking-tight ${alert ? "text-red-400" : "text-white"}`;

  if (size === "slim") {
    // One line: the name, the temperature with humidity beside it, then what it's doing.
    return (
      <button type="button" onClick={onOpen} aria-label={aria} className={`${shell} @container items-center gap-3 px-4`} data-testid="kiosk-thermostat-tile">
        <span className="hidden min-w-0 flex-1 basis-0 break-words text-xs font-semibold uppercase tracking-[0.14em] text-white/65 @[30rem]:block">{label}</span>
        <span className={`shrink-0 text-4xl @[22rem]:text-5xl ${tempClass}`}>{temp}</span>
        <HumidityLine t={main} className="text-xl" />
        <StatusLine t={main} className="min-w-0 flex-1 basis-0 justify-end text-sm @[30rem]:justify-end" />
      </button>
    );
  }

  // Row: everything centred, top to bottom: the name, the temperature, humidity, what it's doing.
  // A short tile (the compact row, under 120px) drops the name and puts humidity and what it's
  // doing beside the temperature, so neither shrinks below a readable size; the view names every thermostat.
  return (
    <button type="button" onClick={onOpen} aria-label={aria} className={`${shell} flex-col items-center justify-center px-4 py-2`} style={{ containerType: "size" }} data-testid="kiosk-thermostat-tile">
      <span className={`w-full shrink-0 break-words text-center font-semibold uppercase leading-tight tracking-[0.14em] text-white/65 [@container(max-height:120px)]:hidden`} style={{ fontSize: "min(9cqh, 0.8rem)" }}>{label}</span>
      <span className={`flex min-w-0 max-w-full shrink-0 flex-col items-center [@container(max-height:120px)]:flex-row [@container(max-height:120px)]:gap-4`}>
        <span className={`shrink-0 [--tile-temp:min(44cqh,24cqw,5rem)] [@container(max-height:120px)]:[--tile-temp:min(68cqh,22cqw,5rem)] ${tempClass}`} style={{ fontSize: "var(--tile-temp)" }}>{temp}</span>
        <span className={`flex min-w-0 max-w-full flex-col items-center [@container(max-height:120px)]:items-start`}>
          <span className={`mt-[2cqh] flex max-w-full min-w-0 shrink-0 items-center justify-center gap-3 leading-none [@container(max-height:120px)]:mt-0`} style={{ fontSize: "clamp(1.125rem, 17cqh, 1.625rem)" }}>
            <HumidityLine t={main} />
          </span>
          <span className={`mt-[1cqh] flex w-full min-w-0 shrink-0 justify-center leading-tight [@container(max-height:120px)]:mt-1 [@container(max-height:120px)]:justify-start`} style={{ fontSize: "clamp(0.875rem, 12cqh, 1rem)" }}><StatusLine t={main} className={`[@container(max-height:120px)]:justify-start`} /></span>
        </span>
      </span>
    </button>
  );
}
