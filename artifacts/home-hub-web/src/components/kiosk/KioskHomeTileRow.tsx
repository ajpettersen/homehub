// The tiles along the bottom of Home (music, thermostat, cameras, school morning) and their grid.

import { Backpack, CalendarDays } from "lucide-react";
import { KIOSK_TEXT } from "@/components/kiosk/kioskSizes";
import type { QuickMusic } from "@/components/kiosk/KioskMusic";
import { CamerasTile, NARROW_ROW_TILE, MusicTile, TemperatureTile, TilePlaceholder, TileShell, type TileSize } from "@/components/kiosk/KioskHomeTiles";
import { openKioskCamera } from "@/components/kiosk/KioskCameraView";
import type { RingViewCamera } from "@/components/ring/RingLiveView";
import type { KioskThermostatsData } from "@/components/kiosk/KioskThermostats";
import { nextMorningDeparture, type MorningWindow } from "@/components/kiosk/schoolMorningView";
import type { KioskSummary, Tab } from "./kioskTypes";
import { GLASS, TONES } from "./kioskLayout";
import { HOME_GAP } from "./kioskHomeFit";

interface HomeTileItem { key: string; node: (size: TileSize, width: number) => React.ReactNode }

/** Home's own feeds (music, thermostats): true until their first answer comes back. */
export interface HomePending { music: boolean; thermostats: boolean; cameras: boolean }

/** Home's School morning tile: "Bus at 7:55" (the next one still to come). */
export function morningTileLine(window: MorningWindow, now: Date): string {
  const { departure, msLeft } = nextMorningDeparture(window, now);
  const [hour, minute] = departure.time.split(":").map(Number);
  return `${departure.name} ${msLeft > 0 ? "at" : "left at"} ${hour % 12 || 12}:${String(minute).padStart(2, "0")}`;
}

/**
 * Home's tiles (components/kiosk/KioskHomeTiles.tsx), only the ones that have
 * something to say: music while something is playing, the cameras, the main
 * floor's temperature. The message board's tile left Home on 2026-12-15 (its
 * slot is `staticTile`, kept for a still, no-tap tile the owner may want there). Dinner and chores are the Today
 * card; a grocery ask lives in Kids → Grocery.
 */
export function homeTileItems({ compact, onOpen, music, readings, cameras, pending, remembered, onThermostats, staticTile = null, calendarNote, onSchoolMorning }: {
  summary: KioskSummary; compact: boolean; onOpen: (tab: Tab) => void; music: QuickMusic; readings: KioskThermostatsData | null;
  /** The cameras a parent allowed for this screen (none: no tile). */
  cameras: RingViewCamera[];
  /** Feeds whose first answer hasn't come back yet. */
  pending: HomePending;
  /** The tiles Home showed last time (localStorage): a pending one keeps its slot with a placeholder. */
  remembered: ReadonlySet<string>;
  onThermostats: () => void;
  /**
   * The slot where the message board's tile was (removed 2026-12-15): a still tile that needs no tap, sitting
   * between music and the cameras. Null until one is chosen.
   */
  staticTile?: HomeTileItem | null;
  /** Landscape with nothing coming up: "Coming up" as a tile, not a wide card holding one line. */
  calendarNote?: string;
  /** The School morning view was left with Home while its window lasts: a tile brings it back. */
  onSchoolMorning?: { open: () => void; line: string } | null;
}): HomeTileItem[] {
  const value = compact ? "text-base" : KIOSK_TEXT.value;
  const calendar: HomeTileItem | null = calendarNote ? {
    key: "calendar",
    node: size => (
      <TileShell size={size} glass={GLASS} tone={TONES.primary} icon={<CalendarDays />} label="Coming up" onClick={() => onOpen("calendar")}>
        <span className={`block truncate text-muted-foreground ${value}`}>{calendarNote}</span>
      </TileShell>
    ),
  } : null;
  // Still on the way, and it was there last time: the same slot, empty, so the row doesn't redraw.
  // A slot is kept until every feed has answered, so the row changes at most once, not once per feed.
  const waiting = pending.music || pending.thermostats || pending.cameras;
  const placeholder = (key: string): HomeTileItem => ({ key, node: size => <TilePlaceholder size={size} glass={GLASS} /> });
  // Only while something is playing (paused counts: it can be resumed here); otherwise the Music tab has it all.
  const playing = !music.unavailable && !!music.nowPlaying;
  const musicTile: HomeTileItem | null = playing ? {
    key: "music",
    // Playlist buttons: about 100 px each across the tile, none on a short window (one line of content there).
    node: (size, width) => <MusicTile size={size} glass={GLASS} tone={TONES.violet} music={music} onOpenMusic={() => onOpen("music")} chipRoom={compact ? 0 : Math.floor((width - 32) / 100)} narrow={width < NARROW_ROW_TILE} />,
  } : waiting && remembered.has("music") ? placeholder("music") : null;
  // Nothing connected ({ thermostats: [] }) or no route yet: no tile.
  const main = readings && readings.thermostats.length ? readings : null;
  const temperatureTile: HomeTileItem | null = main ? {
    key: "temperature",
    node: size => <TemperatureTile size={size} glass={GLASS} tone={TONES.amber} data={main} onOpen={onThermostats} />,
  } : waiting && remembered.has("temperature") ? placeholder("temperature") : null;
  // "Who's out there?": one tap opens the live view (the picker, or the only camera). Never a picture here.
  const camerasTile: HomeTileItem | null = cameras.length ? {
    key: "cameras",
    node: (size, width) => <CamerasTile size={size} glass={GLASS} tone={TONES.sky} cameras={cameras} onOpen={() => openKioskCamera()} narrow={width < NARROW_ROW_TILE} />,
  } : waiting && remembered.has("cameras") ? placeholder("cameras") : null;
  // Back to the School morning view (it replaces the School today card while its window lasts).
  const schoolTile: HomeTileItem | null = onSchoolMorning ? {
    key: "school-morning",
    node: size => (
      <TileShell size={size} glass={GLASS} tone="bg-orange-500/15 text-orange-700 dark:text-orange-300" icon={<Backpack />} label="School morning" onClick={onSchoolMorning.open}>
        <span className={`block truncate ${value}`}>{onSchoolMorning.line}</span>
      </TileShell>
    ),
  } : null;
  // When room runs out the temperature goes first (a thermostat alert still pops up and leaves a pill).
  return [schoolTile, calendar, musicTile, staticTile, camerasTile, temperatureTile].filter((item): item is HomeTileItem => !!item);
}

/** `cols` is the number of slots. Landscape's row passes the number of tiles, so they share it evenly with no hole. */
export function HomeTileGrid({ items, size, cols, height, width }: { items: HomeTileItem[]; size: TileSize; cols: number; height: number; width: number }) {
  const rows = Math.max(1, Math.ceil(items.length / cols));
  const tileWidth = (width - HOME_GAP * (cols - 1)) / cols;
  return (
    <div className="grid shrink-0 gap-3" style={{ height, gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))` }}>
      {items.map((item, index) => {
        // An odd one out at the end of a two-across grid takes the whole row, so there's no hole.
        const spans = cols === 2 && items.length % 2 === 1 && index === items.length - 1;
        return <div key={item.key} className="min-h-0 min-w-0" style={spans ? { gridColumn: "1 / -1" } : undefined}>{item.node(size, spans ? width : tileWidth)}</div>;
      })}
    </div>
  );
}
