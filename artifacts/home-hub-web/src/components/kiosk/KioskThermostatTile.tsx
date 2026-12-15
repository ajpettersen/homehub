// Home's thermostat tile: the main thermostat as a small dark display (a big
// thin temperature in the middle, the setpoint and what it's doing beside it,
// humidity small). A tap opens every thermostat (KioskThermostatsView), where
// a parent can change one with the PIN. Nothing on the tile changes anything.

import { Droplets, Flame, Snowflake } from "lucide-react";
import type { TileSize } from "./KioskHomeTiles";
import { formatMainTemp, kioskDegrees, mainThermostat, type KioskThermostat, type KioskThermostatsData } from "./KioskThermostats";
import { THERMOSTAT_PANEL, panelRing } from "./KioskThermostatPanel";
import { modeWord, runningWord, setpointLabel, setpointsFor } from "./kioskThermostatControl";

/** "Heat to 68", "Heat to 66 · Cool to 74", "Off"; offline: "Not reporting". */
export function tileSetpoints(t: KioskThermostat): string {
  if (!t.online) return "Not reporting";
  const kinds = setpointsFor(t.mode);
  if (kinds.length === 0) return modeWord(t.mode);
  return kinds.map(kind => setpointLabel(kind, kind === "heat" ? t.heatSetpoint : t.coolSetpoint, t.unit)).join(" · ");
}

/** The setpoint line, led by a flame or snowflake while it's heating or cooling ("Heating" for screen readers). */
function SetpointLine({ t, start = false }: { t: KioskThermostat; start?: boolean }) {
  const running = t.online ? runningWord(t.running) : null;
  const heating = t.running === "heating";
  return (
    <span className={`flex max-w-full min-w-0 items-center ${start ? "justify-start" : "justify-end"} gap-1 ${running ? (heating ? "text-orange-300" : "text-sky-300") : "text-white/90"}`}>
      {running && (heating ? <Flame className="h-4 w-4 shrink-0" aria-hidden /> : <Snowflake className="h-4 w-4 shrink-0" aria-hidden />)}
      {running && <span className="sr-only">{running}, </span>}
      <span className="truncate">{tileSetpoints(t)}</span>
    </span>
  );
}

/**
 * "Upstairs 67° · Cabin 55°" for the other thermostats, so the cabin is still a glance away (red
 * while one has an alert). A long name is cut, never its temperature.
 */
function OthersLine({ main, others, className = "" }: { main: KioskThermostat; others: KioskThermostat[]; className?: string }) {
  return (
    <span className={`flex min-w-0 items-baseline gap-1 text-white/65 ${className}`}>
      {others.map((t, index) => (
        <span key={`${t.place}-${t.name}-${index}`} className={`flex min-w-0 items-baseline gap-1 ${t.alert ? "text-red-400" : ""}`}>
          {index > 0 && <span className="shrink-0 text-white/65" aria-hidden>·</span>}
          <span className="min-w-0 truncate">{t.place === main.place ? t.name : t.place}</span>
          <span className="shrink-0 tabular-nums">{t.online ? kioskDegrees(t.temperature, t.unit) : "offline"}</span>
        </span>
      ))}
    </span>
  );
}

/** The others a narrow tile has room for: those at another place (the cabin) when there are any. */
function awayFirst(main: KioskThermostat, others: KioskThermostat[]): KioskThermostat[] {
  const away = others.filter(t => t.place !== main.place);
  return away.length ? away : others;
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
  const shell = `${THERMOSTAT_PANEL} ${panelRing(alert)} flex h-full w-full min-w-0 overflow-hidden text-left active:opacity-85`;
  const aria = `${label} ${temp}, ${status}. All thermostats`;

  if (size === "slim") {
    // Narrow (two slim tiles across): the temperature first. Wide (a slim tile alone across a portrait
    // screen): the temperature centred between the name and the cabin, like the row tile.
    return (
      <button type="button" onClick={onOpen} aria-label={aria} className={`${shell} @container items-center gap-3 px-4`} data-testid="kiosk-thermostat-tile">
        <span className={`shrink-0 text-4xl font-extralight leading-none tabular-nums @[34rem]:order-2 @[34rem]:text-5xl ${alert ? "text-red-400" : ""}`}>{temp}</span>
        <span className="flex min-w-0 flex-1 flex-col @[34rem]:order-1 @[34rem]:basis-0">
          <span className="truncate text-xs font-semibold uppercase tracking-[0.14em] text-white/65">{label}</span>
          <span className="text-base"><SetpointLine t={main} start /></span>
        </span>
        {/* The cabin and humidity on the right; a narrow tile keeps them to under half its width. */}
        <span className="flex min-w-0 max-w-[45%] shrink flex-col items-end text-right text-base text-white/65 @[34rem]:order-3 @[34rem]:max-w-none @[34rem]:flex-1 @[34rem]:basis-0">
          {others.length > 0 && <>
            <OthersLine main={main} others={awayFirst(main, others)} className="max-w-full justify-end @[34rem]:hidden" />
            <OthersLine main={main} others={others} className="hidden max-w-full justify-end @[34rem]:flex" />
          </>}
          {main.humidity !== null && main.online && (
            <span className="flex shrink-0 items-center gap-1 tabular-nums"><Droplets className="h-4 w-4" aria-hidden />{main.humidity}%</span>
          )}
        </span>
      </button>
    );
  }

  // Row: three columns around a centred temperature, sized from the tile's own height.
  return (
    <button type="button" onClick={onOpen} aria-label={aria} className={`${shell} items-stretch gap-3 px-5 py-3`} style={{ containerType: "size" }} data-testid="kiosk-thermostat-tile">
      <span className="flex min-w-0 flex-1 basis-0 flex-col justify-between gap-1 text-base">
        <span className="truncate text-xs font-semibold uppercase tracking-[0.14em] text-white/65">{label}</span>
        {others.length
          ? <OthersLine main={main} others={others} />
          : <span className="truncate text-white/65">{main.online ? modeWord(main.mode) : ""}</span>}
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
