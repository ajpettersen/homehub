// Home's thermostat tile: the main thermostat as a small dark display (a big
// thin temperature in the middle, the setpoint and what it's doing beside it,
// humidity small). A tap opens every thermostat (KioskThermostatsView), where
// a parent can change one with the PIN. Nothing on the tile changes anything.

import { Droplets, Flame, Snowflake } from "lucide-react";
import type { TileSize } from "./KioskHomeTiles";
import { formatMainTemp, kioskDegrees, mainThermostat, type KioskThermostat, type KioskThermostatsData } from "./KioskThermostats";
import { THERMOSTAT_PANEL } from "./KioskThermostatPanel";
import { modeWord, runningWord, setpointLabel, setpointsFor } from "./kioskThermostatControl";

/** "Heat to 68", "Heat to 66 · Cool to 74", "Off"; offline: "Not reporting". */
export function tileSetpoints(t: KioskThermostat): string {
  if (!t.online) return "Not reporting";
  const kinds = setpointsFor(t.mode);
  if (kinds.length === 0) return modeWord(t.mode);
  return kinds.map(kind => setpointLabel(kind, kind === "heat" ? t.heatSetpoint : t.coolSetpoint, t.unit)).join(" · ");
}

/** The setpoint line, led by a flame or snowflake while it's heating or cooling ("Heating" for screen readers). */
function SetpointLine({ t }: { t: KioskThermostat }) {
  const running = t.online ? runningWord(t.running) : null;
  const heating = t.running === "heating";
  return (
    <span className={`flex max-w-full min-w-0 items-center justify-end gap-1 ${running ? (heating ? "text-orange-300" : "text-sky-300") : "text-white/90"}`}>
      {running && (heating ? <Flame className="h-4 w-4 shrink-0" aria-hidden /> : <Snowflake className="h-4 w-4 shrink-0" aria-hidden />)}
      {running && <span className="sr-only">{running}, </span>}
      <span className="truncate">{tileSetpoints(t)}</span>
    </span>
  );
}

/** "Cabin 58°" for the other thermostats, so the cabin is still a glance away. */
function othersLine(main: KioskThermostat, others: KioskThermostat[]): string {
  return others.map(t => `${t.place === main.place ? t.name : t.place} ${t.online ? kioskDegrees(t.temperature, t.unit) : "offline"}`).join(" · ");
}

export function TemperatureTile({ size, data, onOpen }: {
  size: TileSize; glass?: string; tone?: string; data: KioskThermostatsData; onOpen: () => void;
}) {
  const main = mainThermostat(data);
  if (!main) return null;
  const { temp, status } = formatMainTemp(main);
  const label = main.name === main.place || !main.name ? main.place : main.name;
  const others = data.thermostats.filter(t => t !== main);
  const alert = main.alert !== null;
  const shell = `${THERMOSTAT_PANEL} flex h-full w-full min-w-0 overflow-hidden text-left active:opacity-85 ${alert ? "ring-4 ring-red-500/80" : ""}`;
  const aria = `${label} ${temp}, ${status}. All thermostats`;

  if (size === "slim") {
    return (
      <button type="button" onClick={onOpen} aria-label={aria} className={`${shell} items-center gap-3 px-4`} data-testid="kiosk-thermostat-tile">
        <span className={`shrink-0 text-4xl font-extralight leading-none tabular-nums ${alert ? "text-red-400" : ""}`}>{temp}</span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-xs font-semibold uppercase tracking-[0.14em] text-white/65">{label}</span>
          <span className="text-base"><SetpointLine t={main} /></span>
        </span>
      </button>
    );
  }

  // Row: three columns around a centred temperature, sized from the tile's own height.
  return (
    <button type="button" onClick={onOpen} aria-label={aria} className={`${shell} items-stretch gap-3 px-5 py-3`} style={{ containerType: "size" }} data-testid="kiosk-thermostat-tile">
      <span className="flex min-w-0 flex-1 basis-0 flex-col justify-between gap-1 text-base">
        <span className="truncate text-xs font-semibold uppercase tracking-[0.14em] text-white/65">{label}</span>
        <span className="truncate text-white/65">{others.length ? othersLine(main, others) : main.online ? modeWord(main.mode) : ""}</span>
      </span>
      <span className={`flex shrink-0 items-center justify-center font-extralight leading-none tabular-nums tracking-tight ${alert ? "text-red-400" : "text-white"}`}
        style={{ fontSize: "min(78cqh, 22cqw, 5.5rem)" }}>
        {temp}
      </span>
      <span className="flex min-w-0 flex-1 basis-0 flex-col items-end justify-between gap-1 text-right text-base">
        <span className="flex h-6 items-center gap-1 tabular-nums text-white/65">
          {main.humidity !== null && main.online && <><Droplets className="h-4 w-4" aria-hidden />{main.humidity}%</>}
        </span>
        <SetpointLine t={main} />
      </span>
    </button>
  );
}
