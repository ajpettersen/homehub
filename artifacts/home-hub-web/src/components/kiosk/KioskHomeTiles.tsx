import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Loader2, Music, Pause, Play, ShoppingCart, Thermometer, TriangleAlert, X } from "lucide-react";
import { KIOSK_TEXT } from "./kioskSizes";
import type { KioskGroceryRequest } from "./KidRequests";
import type { QuickMusic, QuickPlaylist } from "./KioskMusic";

// The tiles under Home's calendar (pages/Kiosk.tsx → HomeTab). Each one either
// answers a question at a glance or does something in one tap; a tile that is
// only a way to another tab doesn't belong here (the tabs are along the bottom).
//
// Two sizes: "row", the landscape row across the bottom (a label line and two
// lines of content), and "slim", one line, for portrait and short windows.
// Heights are fixed (nothing on the wall screen scrolls); text truncates.

export type TileSize = "row" | "slim";
/** The landscape row's height, and the slim tile's. */
// Normal fits Music's busiest content exactly: a 28 px label, a 48 px now-playing
// line and a row of 48 px playlist buttons, with 6 px gaps and 12 px padding.
export const HOME_ROW_TILE = { normal: 160, compact: 112 };
/** Below this a row tile drops its extras (the Ask pill, the album art) so the words keep room. */
export const NARROW_ROW_TILE = 300;

export function TileShell({ size, glass, label, icon, tone, onClick, children, ariaLabel }: {
  size: TileSize; glass: string; label: ReactNode; icon: ReactNode; tone: string;
  onClick?: () => void; children: ReactNode; ariaLabel?: string;
}) {
  const body = size === "row" ? (
    <>
      <span className={`flex h-7 min-w-0 shrink-0 items-center gap-2.5 text-muted-foreground ${KIOSK_TEXT.label}`}>
        <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg [&_svg]:h-4 [&_svg]:w-4 ${tone}`}>{icon}</span>
        <span className="min-w-0 truncate">{label}</span>
      </span>
      <span className="flex min-h-0 min-w-0 flex-1 flex-col justify-center">{children}</span>
    </>
  ) : (
    <>
      <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl [&_svg]:h-5 [&_svg]:w-5 ${tone}`}>{icon}</span>
      <span className="flex min-w-0 flex-1 flex-col justify-center">
        <span className={`block truncate text-muted-foreground ${KIOSK_TEXT.label}`}>{label}</span>
        {children}
      </span>
    </>
  );
  const shell = `flex h-full w-full min-w-0 overflow-hidden rounded-[1.75rem] text-left ${size === "row" ? "flex-col gap-1.5 px-5 py-3" : "items-center gap-3 px-4"} ${glass}`;
  // A tile with its own buttons (Music) can't be one big button: its body is a div.
  return onClick
    ? <button type="button" onClick={onClick} aria-label={ariaLabel} className={`${shell} active:opacity-80`}>{body}</button>
    : <div className={shell} aria-label={ariaLabel} role="group">{body}</div>;
}

// ── Grocery ask: one tap opens the kids' grocery-ask sheet; asks wait for a parent ──

export function GroceryTile({ size, glass, tone, waiting, pendingOnTheWay, onAsk, narrow = false }: {
  size: TileSize; glass: string; tone: string; waiting: KioskGroceryRequest[];
  /** A narrow row tile: no Ask pill (the whole tile is the button). */
  narrow?: boolean;
  /** Asks sent from this screen that the server hasn't answered yet (they count as waiting). */
  pendingOnTheWay?: number; onAsk: () => void;
}) {
  const count = waiting.length + (pendingOnTheWay ?? 0);
  const words = waiting.slice(0, 3).map(item => item.text).join(", ");
  return (
    <TileShell size={size} glass={glass} tone={tone} icon={<ShoppingCart />} label="Grocery ask" onClick={onAsk} ariaLabel={count ? `Grocery ask, ${count} waiting for a parent` : "Grocery ask"}>
      <span className="flex min-w-0 items-center gap-3">
        <span className="min-w-0 flex-1">
          <span className={`block truncate ${KIOSK_TEXT.value}`}>{size === "row" ? "Ask for something" : count ? `${count} waiting` : "Ask for something"}</span>
          {size === "row" && (
            <span className="block truncate text-base text-muted-foreground">
              {count ? `${count} waiting for a parent${words ? ` · ${words}` : ""}` : "A parent says yes in the app"}
            </span>
          )}
        </span>
        {size === "row" && !narrow && (
          <span className="flex h-12 shrink-0 items-center gap-1.5 rounded-full bg-primary px-4 text-base font-medium text-primary-foreground" aria-hidden>
            <ShoppingCart className="h-5 w-5" /> Ask
          </span>
        )}
      </span>
    </TileShell>
  );
}

// ── Music: what's playing with play/pause, and each person's playlists one tap away ──

export function MusicTile({ size, glass, tone, music, onOpenMusic, chipRoom, narrow = false }: {
  size: TileSize; glass: string; tone: string; music: QuickMusic; onOpenMusic: () => void;
  /** A narrow row tile: no album art, so the song's title keeps room. */
  narrow?: boolean;
  /** How many playlist buttons fit across (the tile's width decides). */
  chipRoom: number;
}) {
  const playing = music.nowPlaying;
  const play = async (playlist: QuickPlaylist) => { if (!(await music.play(playlist))) onOpenMusic(); };
  const toggle = (
    <button
      type="button"
      onClick={() => void music.toggle()}
      disabled={!!music.busy || (!playing && !music.placeName)}
      aria-label={playing?.isPlaying ? "Pause" : "Play"}
      className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground active:scale-95 disabled:opacity-40"
    >
      {music.busy === "pause" || music.busy === "play" ? <Loader2 className="h-5 w-5 animate-spin" /> : playing?.isPlaying ? <Pause className="h-5 w-5" /> : <Play className="ml-0.5 h-5 w-5" />}
    </button>
  );
  const nowLine = (
    <button type="button" onClick={onOpenMusic} className="flex min-w-0 flex-1 items-center gap-3 text-left active:opacity-70">
      {narrow ? null : playing?.imageUrl
        ? <img src={playing.imageUrl} alt="" className="h-12 w-12 shrink-0 rounded-lg object-cover" />
        : <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"><Music className="h-5 w-5" /></span>}
      {/* Two 24 px lines, as tall as the art, so the playlist buttons fit under it. */}
      <span className="min-w-0 flex-1 leading-6">
        <span className={`block truncate ${music.status ? "text-base" : KIOSK_TEXT.value} leading-6 ${music.status && !music.status.ok ? "text-destructive" : ""}`}>
          {music.status?.text ?? (playing ? playing.title : "Nothing playing")}
        </span>
        {!music.status && <span className="block truncate text-base leading-6 text-muted-foreground">{playing ? playing.subtitle : music.placeName ? `Plays on ${music.placeName}` : "Pick a place on the Music tab"}</span>}
      </span>
    </button>
  );
  // One button per person (their first tagged playlist); the Music tab has the rest.
  const chips = music.playlists.filter((item, index, all) => all.findIndex(other => other.person === item.person) === index).slice(0, Math.max(0, chipRoom));
  const label = music.placeName ? <>Music · <span className="normal-case tracking-normal">{music.placeName}</span></> : "Music";
  if (size === "slim") {
    return (
      <TileShell size={size} glass={glass} tone={tone} icon={<Music />} label={label}>
        <span className="flex min-w-0 items-center gap-2">
          <span className={`min-w-0 flex-1 truncate ${KIOSK_TEXT.value}`}>{music.status?.text ?? (playing ? playing.title : "Nothing playing")}</span>
          {toggle}
        </span>
      </TileShell>
    );
  }
  return (
    <TileShell size={size} glass={glass} tone={tone} icon={<Music />} label={label}>
      <span className="flex min-w-0 items-center gap-3">{nowLine}{toggle}</span>
      {chips.length > 0 && (
        <span className="mt-1.5 flex min-w-0 gap-2">
          {chips.map(playlist => (
            <button
              key={`${playlist.person}:${playlist.id}`}
              type="button"
              onClick={() => void play(playlist)}
              disabled={!!music.busy}
              aria-label={`Play ${playlist.name}`}
              title={playlist.name}
              className="flex h-12 min-w-0 flex-1 items-center justify-center gap-2 rounded-full bg-secondary px-3 text-base font-medium text-secondary-foreground active:scale-95 disabled:opacity-50"
            >
              {music.busy === "play" ? <Loader2 className="h-4 w-4 shrink-0 animate-spin" /> : <Play className="h-4 w-4 shrink-0" />}
              {/* The kid's name: they look for their own (the playlist's name is in the label and tooltip). */}
              <span className="min-w-0 truncate">{playlist.person}</span>
            </button>
          ))}
        </span>
      )}
    </TileShell>
  );
}

// ── Temperature: the main floor at a glance; tap for every thermostat (read-only) ──

/**
 * GET /api/kiosk/thermostats (read-only). Built against the shape the
 * thermostats work agreed on; until that route exists the tile simply hides.
 */
export interface KioskThermostat {
  name: string;
  place: string;
  tempF: number | null;
  setpointF: number | null;
  mode: "heat" | "cool" | "auto" | "off" | string;
  /** What it's doing now. */
  state: "heating" | "cooling" | "idle" | "off" | string;
  asOf: string | null;
  /** The one Home shows (the main floor). */
  main?: boolean;
}
interface KioskThermostats { thermostats: KioskThermostat[] }

const THERMOSTAT_POLL_MS = 5 * 60_000;
/** A place this cold gets a line across Home ("Cabin is 48°"): pipes freeze. */
export const COLD_ALERT_F = 50;

export function useKioskThermostats(): KioskThermostat[] | null {
  const [readings, setReadings] = useState<KioskThermostat[] | null>(null);
  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/kiosk/thermostats", { cache: "no-store" });
      if (!response.ok) { setReadings(null); return; }
      const body = await response.json() as KioskThermostats;
      setReadings(Array.isArray(body.thermostats) ? body.thermostats : null);
    } catch { /* keep the last reading */ }
  }, []);
  useEffect(() => {
    void load();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, THERMOSTAT_POLL_MS);
    return () => window.clearInterval(timer);
  }, [load]);
  return readings;
}

export function mainThermostat(readings: KioskThermostat[]): KioskThermostat | null {
  return readings.find(reading => reading.main) ?? readings[0] ?? null;
}

function degrees(value: number | null): string {
  return value === null ? "–" : `${Math.round(value)}°`;
}

function doing(reading: KioskThermostat): string {
  if (reading.state === "heating") return `Heating to ${degrees(reading.setpointF)}`;
  if (reading.state === "cooling") return `Cooling to ${degrees(reading.setpointF)}`;
  if (reading.mode === "off" || reading.state === "off") return "Off";
  return reading.setpointF === null ? "Holding" : `Set to ${degrees(reading.setpointF)}`;
}

export function TemperatureTile({ size, glass, tone, readings, onOpen }: {
  size: TileSize; glass: string; tone: string; readings: KioskThermostat[]; onOpen: () => void;
}) {
  const main = mainThermostat(readings);
  if (!main) return null;
  const others = readings.filter(reading => reading !== main);
  const label = main.name === main.place ? main.place : main.name;
  return (
    <TileShell size={size} glass={glass} tone={tone} icon={<Thermometer />} label={label} onClick={onOpen} ariaLabel={`${label} ${degrees(main.tempF)}, ${doing(main)}. All thermostats`}>
      {size === "row" ? (
        <span className="flex min-w-0 items-end gap-4">
          <span className="font-serif text-5xl font-medium leading-none tabular-nums">{degrees(main.tempF)}</span>
          <span className="min-w-0 flex-1 pb-0.5">
            <span className={`block truncate text-base ${main.state === "heating" ? "text-orange-600 dark:text-orange-300" : main.state === "cooling" ? "text-sky-600 dark:text-sky-300" : "text-muted-foreground"}`}>{doing(main)}</span>
            {others.length > 0 && <span className="block truncate text-base text-muted-foreground">{others.map(reading => `${reading.place === main.place ? reading.name : reading.place} ${degrees(reading.tempF)}`).join(" · ")}</span>}
          </span>
        </span>
      ) : (
        <span className={`block truncate ${KIOSK_TEXT.value}`}><span className="tabular-nums">{degrees(main.tempF)}</span> <span className="text-muted-foreground">· {doing(main)}</span></span>
      )}
    </TileShell>
  );
}

/** Every thermostat, Home and Cabin, read-only. (Replaced by the thermostats work's own view once it lands.) */
export function ThermostatSheet({ readings, onClose }: { readings: KioskThermostat[]; onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-40 flex items-start justify-center bg-black/40 p-4 pt-[max(1rem,6vh)]" onClick={onClose}>
      <div role="dialog" aria-label="Thermostats" onClick={event => event.stopPropagation()} className="w-full max-w-3xl rounded-[2.25rem] bg-card p-7 shadow-2xl">
        <div className="mb-5 flex items-center gap-3">
          <Thermometer className="h-8 w-8 text-primary" />
          <h2 className="flex-1 font-serif text-3xl font-semibold">Thermostats</h2>
          <button type="button" onClick={onClose} className="flex h-14 w-14 items-center justify-center rounded-full active:bg-muted" aria-label="Close"><X className="h-7 w-7" /></button>
        </div>
        <ul className="grid gap-3 sm:grid-cols-2">
          {readings.map((reading, index) => (
            <li key={index} className={`rounded-3xl border p-5 ${reading.tempF !== null && reading.tempF <= COLD_ALERT_F ? "border-amber-400/60 bg-amber-500/10" : "border-border bg-background/60"}`}>
              <p className={`truncate text-muted-foreground ${KIOSK_TEXT.label}`}>{reading.place}</p>
              <p className="truncate text-lg">{reading.name}</p>
              <p className="mt-2 font-serif text-5xl font-medium tabular-nums">{degrees(reading.tempF)}</p>
              <p className="mt-1 truncate text-base text-muted-foreground">{doing(reading)}</p>
            </li>
          ))}
        </ul>
        <p className="mt-5 text-base text-muted-foreground">Change the temperature in the thermostat's own app.</p>
      </div>
    </div>
  );
}

// ── A thin line across Home for something that needs a look (a cold cabin) ──

export const HOME_ALERT_HEIGHT = 48;

export function homeAlerts(readings: KioskThermostat[] | null): string[] {
  return (readings ?? [])
    .filter(reading => reading.tempF !== null && reading.tempF <= COLD_ALERT_F)
    .map(reading => `${reading.place === reading.name ? reading.place : `${reading.place} ${reading.name}`} is ${degrees(reading.tempF)}`);
}

export function HomeAlert({ text, glass, onClick }: { text: string; glass: string; onClick?: () => void }) {
  return (
    <button type="button" onClick={onClick} className={`flex shrink-0 items-center gap-3 rounded-full px-5 text-left active:opacity-80 ${glass} !border-amber-400/60 !bg-amber-50/85 text-amber-900 dark:!bg-amber-950/60 dark:text-amber-100`} style={{ height: HOME_ALERT_HEIGHT }}>
      <TriangleAlert className="h-5 w-5 shrink-0" />
      <span className="min-w-0 flex-1 truncate text-lg">{text}</span>
    </button>
  );
}
