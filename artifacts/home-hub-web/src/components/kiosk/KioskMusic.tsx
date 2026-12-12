import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState } from "react";
import { DEVICE_NAME, WEB_PLAYBACK_MESSAGES, type WebPlayback } from "@/components/music/useWebPlayback";
import { KioskSonosFix } from "@/components/kiosk/KioskSonosFix";
import { SonosRooms, useSonosRooms, type SonosFavorite, type SonosGroup, type SonosRoom } from "@/components/kiosk/KioskSonosRooms";
import { hiddenExplicitNote, resultKindLabel, useMusicSearch, type MusicSearchResult } from "@/components/music/useMusicSearch";
import {
  AlertCircle, Cast, Check, CheckCircle2, ChevronLeft, ChevronRight, Disc3, Laptop, ListMusic, Loader2, Mic2, Music, Pause, Play,
  Search, SkipBack, SkipForward, Smartphone, Speaker, SlidersHorizontal, Tv, Volume1, Volume2, Waves, X, type LucideIcon,
} from "lucide-react";

// The wall screen's Music tab, shaped like the Spotify app: a search box that
// answers as you type, the music that's playing with big controls, where it's
// playing (always on screen, one tap to change), and the household's
// playlists as big tiles. It talks only to /api/kiosk/music* and
// /api/kiosk/sonos*; the server holds the logins. Anything going wrong here
// stays inside this tab and says what fixes it.
//
// Nothing on the wall screen scrolls. Lists show a page at a time, sized to
// however much room the screen has, with big Previous / Next buttons.

interface MusicSpeaker { id: string; name: string; type: string; isActive: boolean; volumePercent: number | null; supportsVolume: boolean }
interface MusicNowPlaying {
  isPlaying: boolean; title: string; subtitle: string; imageUrl: string | null;
  durationMs: number | null; progressMs: number | null; speaker: MusicSpeaker | null; canSkip: boolean;
}
/** `people`: first names a parent tagged the playlist with in Settings ("Holden's"). */
interface MusicPlaylist { id: string; name: string; imageUrl: string | null; trackCount: number | null; people?: string[] }
interface MusicState {
  problem: string | null;
  message: string | null;
  nowPlaying: MusicNowPlaying | null;
  speakers: MusicSpeaker[];
  playlists: MusicPlaylist[];
  /** Where music goes when nothing plays and this screen hasn't picked a place (Settings → Voice). */
  defaultPlace?: string | null;
}

const POLL_MS = 4_000;
const NO_SPEAKERS = "No speakers are on. Open Spotify on a speaker or phone first.";
/** Problems that mean there's nothing to control at all; the tab just explains. */
const BLOCKING = new Set(["not_set_up", "not_connected", "reconnect"]);
/** Row tiles (songs, places): smallest and largest height, narrowest width (px). */
const ROW_TILE = { min: 80, max: 104, minWidth: 300 };
/**
 * Cover tiles (playlists, albums, artists). With the height for it, a big
 * square picture with the name under it (its heights come from the column
 * width); otherwise the shelf shape, the picture beside the name.
 */
const COVER_TILE = { min: 140, max: 236, minWidth: 190 };
const SHELF_TILE = { min: 96, max: 160, minWidth: 300 };
/** A tall cover tile's padding, and everything in it that isn't the picture (padding, border, name, line under it) (px). */
const COVER_PAD_PX = 10;
const COVER_CHROME_PX = 2 * COVER_PAD_PX + 4 + 28 + 24 + 6;
type CoverShape = "tall" | "wide";
const CoverShapeContext = createContext<CoverShape>("tall");
/** The gap between tiles, and the Previous / Next row with the gap above it (px). */
const GAP_PX = 12;
const PAGER_PX = 64 + 12;
/** A title row at least this tall (chips, or a button beside the title) can hold the Previous / Next buttons itself (px). */
const HEAD_PAGER_MIN_TITLE_PX = 56;
/** ...and is wide enough to give the buttons room beside the title (px across). */
const HEAD_PAGER_MIN_W = 560;
/** Without its title row a panel also slims its padding from 20 to 12 px; the height that frees (px). */
const NO_TITLE_PAD_SAVED_PX = 2 * (20 - 12);
/** Too short for a row and the Previous / Next row: the two buttons sit beside the one row instead (px across). */
const SIDE_PAGER_W_PX = 2 * (64 + 12);
/** The wall screen's frosted panels over the background photo (same as pages/Kiosk.tsx). */
const GLASS = "border border-white/40 bg-white/72 shadow-[0_8px_32px_-12px_rgb(0_0_0/0.35)] backdrop-blur-2xl dark:border-white/10 dark:bg-neutral-950/55";
/** A tile's resting look on the glass. */
const TILE_LOOK = "border-white/50 bg-white/55 active:bg-white/80 dark:border-white/10 dark:bg-white/5 dark:active:bg-white/10";
/**
 * Landscape screens (the wall tablet sideways, laptops, monitors) put the
 * player beside the list instead of above it, down to this height: below the
 * second height (a landscape tablet with a reminder up) it's a shorter player,
 * small art beside the title, so the list keeps the whole right side.
 */
const SIDE_BY_SIDE_MIN_W = 960;
const SIDE_BY_SIDE_MIN_H = 330;
const SIDE_FULL_PLAYER_MIN_H = 540;
/** A short side player shows the song's progress bar only with this much height. */
const SIDE_PROGRESS_MIN_H = 400;
/** Below this tab height (the keyboard up on a landscape tablet) the player steps aside while the search box has focus. */
const PLAYER_HIDES_FOCUSED_MAX_H = 400;
/** Below this tab height the player shrinks to a strip; below the second, a list open on its own hides it. */
const FULL_PLAYER_MIN_H = 900;
const PLAYER_HIDES_MAX_H = 760;
/** Search results in a tab shorter than this show the Top result as an ordinary first row. */
const TIGHT_RESULTS_MAX_H = 700;
/** How long a "Playing on…" or a problem stays up. */
const OK_MS = 4_000;
const PROBLEM_MS = 12_000;
/** A problem that offers other places stays up long enough to pick one. */
const RETRY_MS = 60_000;
const VOLUME_STEP = 5;
/** "Connecting…" this long means a room is being woken: say it can take a moment. */
const SLOW_MS = 5_000;
/** The label for picking the music up where it was (moving it, or Play with nothing on). */
const MOVED = "the music";

/**
 * Somewhere music can play: the Sonos rooms playing together now, every
 * room, one room, a Spotify speaker (phone, TV, Echo…), or this computer.
 * A Spotify speaker that is a Sonos room isn't listed twice.
 */
interface Place {
  key: string; name: string; detail: string; type: string;
  roomIds: string[] | null; deviceId: string | null; here?: boolean;
  /**
   * Spotify can play there right now: a Spotify speaker, this computer, or a
   * Sonos room Spotify lists (itself or the room leading its group). Other
   * rooms may still work once the server wakes them, but may not.
   */
  ready?: boolean;
}
const LAST_PLACE_KEY = "homehub.kiosk.music.lastPlace";

/** "Kitchen + 1" is Spotify's name for the Kitchen leading a Sonos group. */
function placeName(name: string): string {
  return name.replace(/\s*\+\s*\d+\s*$/, "").trim().toLowerCase();
}

function roomsLabel(roomIds: string[], rooms: SonosRoom[]): string {
  const names = roomIds.map(id => rooms.find(room => room.id === id)?.name).filter((name): name is string => !!name);
  if (names.length <= 2) return names.join(" and ");
  return `${names[0]} + ${names.length - 1} more`;
}

/** The place a Sonos group is: Everywhere, one room, or those rooms together. */
function groupPlace(group: SonosGroup, rooms: SonosRoom[]): Place {
  if (rooms.length > 1 && group.roomIds.length === rooms.length) return everywherePlace(rooms);
  if (group.roomIds.length === 1) {
    const room = rooms.find(item => item.id === group.roomIds[0]);
    return { key: `room:${group.roomIds[0]}`, name: room?.name ?? group.name, detail: "Sonos", type: "speaker", roomIds: group.roomIds, deviceId: null };
  }
  const ids = [...group.roomIds].sort();
  return { key: `group:${ids.join(",")}`, name: roomsLabel(group.roomIds, rooms), detail: `${group.roomIds.length} rooms together`, type: "speaker", roomIds: group.roomIds, deviceId: null };
}

/** The Sonos rooms Spotify can reach now: Spotify lists the room, or the room leading its group ("Kitchen + 1"). */
function roomsSpotifySees(rooms: SonosRoom[], groups: SonosGroup[], speakers: MusicSpeaker[]): Set<string> {
  const listed = new Set(speakers.map(speaker => placeName(speaker.name)));
  const seen = new Set<string>();
  for (const room of rooms) {
    const group = groups.find(item => item.roomIds.includes(room.id));
    const leader = group ? rooms.find(item => item.id === group.coordinatorId) : null;
    if (listed.has(placeName(room.name)) || (leader && listed.has(placeName(leader.name)))) seen.add(room.id);
  }
  return seen;
}

function everywherePlace(rooms: SonosRoom[]): Place {
  return { key: "everywhere", name: "Everywhere", detail: `All ${rooms.length} Sonos rooms`, type: "everywhere", roomIds: rooms.map(room => room.id), deviceId: null };
}

function placesFrom(rooms: SonosRoom[], groups: SonosGroup[], speakers: MusicSpeaker[], canPlayHere: boolean): Place[] {
  const places: Place[] = [];
  // Rooms already playing together come first: that's usually where you want it.
  for (const group of groups) {
    if (group.roomIds.length > 1 && group.roomIds.length < rooms.length && (group.playback !== "idle" || group.nowPlaying)) {
      places.push(groupPlace(group, rooms));
    }
  }
  if (rooms.length > 1) places.push(everywherePlace(rooms));
  for (const room of rooms) places.push({ key: `room:${room.id}`, name: room.name, detail: "Sonos", type: "speaker", roomIds: [room.id], deviceId: null });
  const roomNames = new Set(rooms.map(room => placeName(room.name)));
  for (const speaker of speakers) {
    if (roomNames.has(placeName(speaker.name))) continue;
    places.push({ key: `speaker:${speaker.id}`, name: speaker.name, detail: "Spotify speaker", type: speaker.type, roomIds: null, deviceId: speaker.id });
  }
  if (canPlayHere) places.push({ key: "here", name: "This computer", detail: `Shows in Spotify as "${DEVICE_NAME}"`, type: "computer", roomIds: null, deviceId: null, here: true });
  const seen = roomsSpotifySees(rooms, groups, speakers);
  return places.map(place => withReadiness(place, seen));
}

/** Marks whether Spotify can play there now (a group or Everywhere needs one room Spotify sees, to lead it). */
function withReadiness(place: Place, seen: Set<string>): Place {
  return { ...place, ready: place.roomIds ? place.roomIds.some(id => seen.has(id)) : true };
}

/**
 * The order places are offered in: rooms playing together first (where you
 * usually want it), then places Spotify can play on now, then rooms it can't
 * see yet, and last the ones that didn't connect this time.
 */
function placeRank(place: Place, failed: ReadonlySet<string>): number {
  if (failed.has(place.key)) return 3;
  if (place.key.startsWith("group:")) return 0;
  return place.ready ? 1 : 2;
}

/** A place's second line: what it is, and whether it's ready or didn't connect. */
function placeDetail(place: Place, failed: ReadonlySet<string>): string {
  if (failed.has(place.key)) return "Didn't connect last time";
  if (place.roomIds && place.ready && place.key !== "everywhere" && !place.key.startsWith("group:")) return "Sonos · Ready";
  return place.detail;
}

/** "Spotify can't reach the Sport Court. In the Spotify app…" → the first sentence, and the rest. */
function splitMessage(text: string): { head: string; rest: string } {
  const match = /^(.+?[.!?])\s+(.+)$/s.exec(text.trim());
  return match ? { head: match[1], rest: match[2] } : { head: text.trim(), rest: "" };
}

function readLastPlace(): string | null {
  try { return window.localStorage.getItem(LAST_PLACE_KEY); } catch { return null; }
}

function rememberPlace(key: string): void {
  try { window.localStorage.setItem(LAST_PLACE_KEY, key); } catch { /* private mode: just don't remember */ }
}

function placeIcon(place: Place | null): LucideIcon {
  if (!place) return Speaker;
  if (place.type === "everywhere") return Waves;
  switch (place.type.toLowerCase()) {
    case "smartphone": case "tablet": return Smartphone;
    case "computer": return Laptop;
    case "tv": return Tv;
    case "castaudio": case "castvideo": return Cast;
    default: return Speaker;
  }
}

function resultIcon(type: MusicSearchResult["type"]): LucideIcon {
  return type === "artist" ? Mic2 : type === "album" ? Disc3 : type === "playlist" ? ListMusic : Music;
}

function resultDetail(item: MusicSearchResult): string {
  if (item.type === "artist") return "Artist";
  const subtitle = item.subtitle.replace(/^Playlist · /, "");
  return subtitle ? `${resultKindLabel(item.type)} · ${subtitle}` : resultKindLabel(item.type);
}

function clockOf(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

function Panel({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return <section className={`rounded-[1.75rem] p-5 ${GLASS} ${className}`}>{children}</section>;
}

function Art({ src, round, Icon = Music, className = "", px }: { src: string | null | undefined; round?: boolean; Icon?: LucideIcon; className?: string; px?: number }) {
  return (
    <span style={px ? { width: px, height: px } : undefined} className={`flex shrink-0 items-center justify-center overflow-hidden bg-muted ${round ? "rounded-full" : "rounded-xl"} ${className}`}>
      {src
        ? <img src={src} alt="" className="h-full w-full object-cover" referrerPolicy="no-referrer" loading="lazy" />
        : <Icon className="h-1/3 w-1/3 text-foreground/60" />}
    </span>
  );
}

/** `small`: the short side player (a landscape tablet with a reminder up): 72 px play, 64 px back and next. */
function RoundButton({ label, onClick, disabled, big, small, children }: {
  label: string; onClick: () => void; disabled?: boolean; big?: boolean; small?: boolean; children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      className={`flex shrink-0 items-center justify-center rounded-full transition-transform active:scale-95 disabled:opacity-35 ${big
        ? `${small ? "h-[4.5rem] w-[4.5rem]" : "h-24 w-24"} bg-primary text-primary-foreground shadow-lg shadow-primary/30`
        : `${small ? "h-16 w-16" : "h-[4.5rem] w-[4.5rem]"} border-2 border-border bg-background text-foreground active:bg-muted`}`}
    >
      {children}
    </button>
  );
}

/** Spotify's progress, moved along locally between checks so the bar doesn't jump every few seconds. */
function useProgress(nowPlaying: MusicNowPlaying | null): number | null {
  const [, tick] = useState(0);
  const base = useRef<{ at: number; progress: number | null }>({ at: Date.now(), progress: null });
  useEffect(() => { base.current = { at: Date.now(), progress: nowPlaying?.progressMs ?? null }; }, [nowPlaying]);
  useEffect(() => {
    if (!nowPlaying?.isPlaying) return;
    const timer = window.setInterval(() => tick(n => n + 1), 1_000);
    return () => window.clearInterval(timer);
  }, [nowPlaying?.isPlaying]);
  if (base.current.progress === null) return null;
  const moved = nowPlaying?.isPlaying ? Date.now() - base.current.at : 0;
  return Math.min(base.current.progress + moved, nowPlaying?.durationMs ?? Infinity);
}

type TileSize = typeof ROW_TILE;

/**
 * How much room the paged area's tiles have, measured as the screen resizes
 * (or the keyboard opens): the height left for tiles when there's no
 * Previous / Next row, and how many columns fit across.
 */
function useTileRoom(size: TileSize, maxColumns: number) {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const gridRef = useRef<HTMLDivElement | null>(null);
  const titleRef = useRef<HTMLDivElement | null>(null);
  const headRef = useRef<HTMLDivElement | null>(null);
  const noteRef = useRef<HTMLParagraphElement | null>(null);
  const [room, setRoom] = useState({ height: 3 * size.min + 2 * GAP_PX, columns: 2, across: 600, tallTitle: false, titlePx: 0, notePx: 0 });
  // The title row's (and its note's) height with the gaps under them, remembered while they're left out.
  const titlePxRef = useRef(0);
  const tallTitleRef = useRef(false);
  const notePxRef = useRef(0);
  const measure = useCallback(() => {
    const box = boxRef.current, panel = panelRef.current, grid = gridRef.current;
    if (!box || !panel || !grid) return;
    const titleGone = panel.dataset.noTitle === "1";
    const noteGone = !titleGone && panel.dataset.noNote === "1";
    if (!titleGone && !noteGone) notePxRef.current = noteRef.current ? noteRef.current.offsetHeight + GAP_PX : 0;
    const notePx = notePxRef.current;
    if (!titleGone && headRef.current) titlePxRef.current = headRef.current.offsetHeight + (noteGone ? notePx : 0);
    if (!titleGone && titleRef.current) tallTitleRef.current = titleRef.current.offsetHeight >= HEAD_PAGER_MIN_TITLE_PX;
    const titlePx = titlePxRef.current;
    const tallTitle = tallTitleRef.current;
    // Everything in the panel that isn't tiles (padding, title, message, top result, pager).
    // Measured as if the title row were there, so leaving it out can't flip the decision back.
    // scrollHeight, not offsetHeight: when the title alone is taller than the room, the panel clips it and the grid is squeezed to 0.
    const panelPx = panel.scrollHeight + (panel.offsetHeight - panel.clientHeight);
    const chrome = panelPx - grid.offsetHeight - (panel.dataset.pager === "1" ? PAGER_PX : 0) + (titleGone ? titlePx + NO_TITLE_PAD_SAVED_PX : noteGone ? notePx : 0);
    // Not clamped at 0: leaving the title out adds its height back, which must start from the real shortfall.
    const height = box.clientHeight - chrome;
    const across = grid.clientWidth - (panel.dataset.sidePager === "1" ? SIDE_PAGER_W_PX : 0);
    const columns = columnsAcross(across, size.minWidth, maxColumns);
    setRoom(current => (current.height === height && current.columns === columns && current.across === across && current.tallTitle === tallTitle && current.titlePx === titlePx && current.notePx === notePx
      ? current : { height, columns, across, tallTitle, titlePx, notePx }));
  }, [size.minWidth, maxColumns]);
  // After every render too (a message line appearing changes the room), before it's painted.
  useLayoutEffect(measure);
  useLayoutEffect(() => {
    const box = boxRef.current, panel = panelRef.current, grid = gridRef.current;
    if (!box || !panel || !grid) return;
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    observer.observe(panel);
    observer.observe(grid);
    return () => observer.disconnect();
  }, [measure]);
  return { boxRef, panelRef, gridRef, titleRef, headRef, noteRef, ...room };
}

/**
 * Tile columns across a width: at least two, unless the width is under one
 * and a half tiles (Previous / Next beside a row on a narrow panel), where
 * two would squeeze each name down to a few letters.
 */
function columnsAcross(across: number, minWidth: number, maxColumns: number): number {
  const fit = Math.floor((across + GAP_PX) / (minWidth + GAP_PX));
  return Math.min(maxColumns, Math.max(across < minWidth * 1.5 ? 1 : 2, fit));
}

/** Whole rows of tiles that fit in a height. */
function rowsIn(height: number, tilePx: number): number {
  return Math.max(0, Math.floor((height + GAP_PX) / (tilePx + GAP_PX)));
}

/** A row tile: a picture or icon, a name, a line under it. Songs and places. */
function Tile({ label, onClick, disabled, selected, busy, image, round, Icon, title, detail, badge }: {
  label: string; onClick: () => void; disabled?: boolean; selected?: boolean; busy?: boolean;
  image?: string | null; round?: boolean; Icon: LucideIcon; title: string; detail?: string; badge?: string;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      className={`flex h-full w-full items-center gap-3 rounded-2xl border-2 p-2 pr-3 text-left disabled:opacity-60 ${selected ? "border-primary bg-primary/10" : TILE_LOOK}`}
    >
      {image !== undefined
        ? <Art src={image} round={round} Icon={Icon} className="h-16 w-16" />
        : <span className="flex h-16 w-16 shrink-0 items-center justify-center rounded-xl bg-muted"><Icon className="h-7 w-7 text-foreground/75" /></span>}
      <span className="min-w-0 flex-1">
        <span className={`${detail ? "line-clamp-1" : "line-clamp-2"} text-lg font-bold leading-snug text-foreground`}>{title}</span>
        {detail && (
          <span className="flex items-center gap-1.5 text-base text-foreground/75">
            {badge && <span className="shrink-0 rounded bg-foreground/15 px-1.5 text-sm font-bold text-foreground" aria-label="Explicit">{badge}</span>}
            <span className="truncate">{detail}</span>
          </span>
        )}
      </span>
      {busy ? <Loader2 className="h-6 w-6 shrink-0 animate-spin text-primary" /> : selected ? <Check className="h-7 w-7 shrink-0 text-primary" /> : null}
    </button>
  );
}

/** A cover tile: a big picture with the name under it, like Spotify's shelves. Playlists, albums, artists. */
function CoverTile({ label, onClick, disabled, busy, image, round, Icon, title, detail }: {
  label: string; onClick: () => void; disabled?: boolean; busy?: boolean;
  image: string | null; round?: boolean; Icon: LucideIcon; title: string; detail?: string;
}) {
  const shape = useContext(CoverShapeContext);
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      style={{ padding: COVER_PAD_PX }}
      className={`relative flex h-full w-full rounded-2xl border-2 text-left disabled:opacity-60 ${TILE_LOOK} ${shape === "wide" ? "items-center gap-3" : "flex-col items-stretch gap-1.5"}`}
    >
      {shape === "wide" ? (
        <>
          <Art src={image} round={round} Icon={Icon} className="aspect-square h-full shadow-md" />
          <span className="min-w-0 flex-1">
            <span className={`${detail ? "line-clamp-2" : "line-clamp-3"} text-lg font-bold leading-snug text-foreground`}>{title}</span>
            {detail && <span className="block truncate text-base text-foreground/75">{detail}</span>}
          </span>
        </>
      ) : (
        <>
          <span className="flex min-h-0 flex-1 justify-center">
            <Art src={image} round={round} Icon={Icon} className="aspect-square h-full max-w-full shadow-md" />
          </span>
          <span className="block truncate text-lg font-bold leading-snug text-foreground">{title}</span>
          {detail && <span className="-mt-1 block truncate text-base text-foreground/75">{detail}</span>}
        </>
      )}
      {busy && (
        <span className="absolute inset-0 flex items-center justify-center rounded-2xl bg-background/60">
          <Loader2 className="h-10 w-10 animate-spin text-primary" />
        </span>
      )}
    </button>
  );
}

/**
 * The area under the player: a title row, a page of tiles that always fits,
 * and big Previous / Next buttons. Never a scrolling list.
 */
function PagedArea<T>({ title, message, alert, items, render, keyOf, empty, extra, top, resetKey, size = ROW_TILE, maxColumns = 3, titleOptional }: {
  title: React.ReactNode; message?: string | null; alert?: boolean; items: T[]; render: (item: T) => React.ReactNode;
  keyOf: (item: T) => string; empty: React.ReactNode; extra?: React.ReactNode;
  /** Something shown above the tiles, like the top search result. */
  top?: React.ReactNode;
  resetKey: string; size?: TileSize; maxColumns?: number;
  /** The title row may be left out when that's the difference between one row of tiles and none (the keyboard up). */
  titleOptional?: boolean;
}) {
  const { boxRef, panelRef, gridRef, titleRef, headRef, noteRef, height: titledHeight, columns: fitColumns, across, tallTitle, titlePx, notePx } = useTileRoom(size, maxColumns);
  const smallest = size === COVER_TILE ? SHELF_TILE.min : size.min;
  const untitledHeight = titledHeight + titlePx + NO_TITLE_PAD_SAVED_PX;
  // Short of room for one row of tiles: first the note under the title goes
  // (the explicit-songs line), then if that's not enough the title row too.
  const tight = !!titleOptional && !alert && !top && titlePx > 0 && rowsIn(titledHeight, smallest) === 0;
  const noNote = tight && notePx > 0 && rowsIn(titledHeight + notePx, smallest) > 0;
  const noTitle = tight && !noNote && rowsIn(untitledHeight, smallest) > 0;
  const height = noTitle ? untitledHeight : noNote ? titledHeight + notePx : titledHeight;
  const columnsFor = (minWidth: number) => columnsAcross(across, minWidth, maxColumns);
  // Cover tiles: big square pictures with the name under them when there's
  // the height for at least two rows of them (or for everything), otherwise
  // the shelf shape (picture beside the name, like Spotify's home grid), so a
  // short area doesn't end up with thumbnail-sized pictures in big tiles.
  let tile = size;
  let columns = fitColumns;
  let coverShape: CoverShape = "tall";
  if (size === COVER_TILE) {
    const tallColumns = columnsFor(COVER_TILE.minWidth);
    const columnPx = (across - GAP_PX * (tallColumns - 1)) / tallColumns;
    const tall = {
      min: Math.round(columnPx * 0.62) + COVER_CHROME_PX,
      max: Math.round(columnPx - 2 * COVER_PAD_PX) + COVER_CHROME_PX,
      minWidth: COVER_TILE.minWidth,
    };
    const tallFits = items.length <= rowsIn(height, tall.min) * tallColumns || rowsIn(height - PAGER_PX, tall.min) >= 2;
    if (tallFits) {
      tile = tall;
      columns = tallColumns;
    } else {
      tile = SHELF_TILE;
      columns = columnsFor(SHELF_TILE.minWidth);
      coverShape = "wide";
    }
  }
  // Everything fits on one page: no Previous / Next, and the panel is only as
  // tall as its tiles so the photo shows below. Otherwise the panel fills the
  // space and the rows stretch a little so no strip is left empty.
  const onePage = items.length <= rowsIn(height, tile.min) * columns;
  // Room for one row but not for the Previous / Next row under it (a short
  // window, or the keyboard up): the buttons go beside that row instead.
  const sidePager = !onePage && rowsIn(height - PAGER_PX, tile.min) === 0 && rowsIn(height, tile.min) > 0;
  // A short, wide panel whose title row is already a row of buttons (the
  // playlists' people, the kinds of result): Previous / Next go up there
  // when the row of them below would cost a row of tiles.
  const headPager = !onePage && !sidePager && !noTitle && tallTitle && across >= HEAD_PAGER_MIN_W && rowsIn(height - PAGER_PX, tile.min) < rowsIn(height, tile.min);
  const rows = onePage ? Math.ceil(items.length / columns) : sidePager ? 1 : headPager ? rowsIn(height, tile.min) : rowsIn(height - PAGER_PX, tile.min);
  const perPage = rows * columns;
  const pages = onePage || perPage === 0 ? 1 : Math.ceil(items.length / perPage);
  const tileRoom = onePage || sidePager || headPager ? height : height - PAGER_PX;
  // Cover tiles grow to use the height even on one page (bigger pictures); row tiles only on a full page.
  const grow = !onePage || size === COVER_TILE;
  const rowPx = rows === 0 ? tile.min
    : grow ? Math.max(tile.min, Math.min(tile.max, Math.floor((tileRoom - GAP_PX * (rows - 1)) / rows))) : tile.min;
  const [page, setPage] = useState(0);
  useEffect(() => { setPage(0); }, [resetKey]);
  const current = Math.min(page, pages - 1);
  const shown = items.slice(current * perPage, current * perPage + perPage);
  // No room for even one row (a problem with buttons above it, the keyboard
  // up): the panel steps aside so the photo shows instead of a title with
  // nothing under it. It stays laid out (invisible, clipped to its space so
  // it can't push past the screen) so it's measured again.
  const noRoom = items.length > 0 && rows === 0;
  return (
    <div ref={boxRef} className={`flex min-h-0 flex-1 flex-col ${noRoom ? "overflow-hidden" : ""}`}>
    <section
      ref={panelRef}
      data-pager={pages > 1 && !sidePager && !headPager ? "1" : "0"}
      data-side-pager={sidePager ? "1" : "0"}
      data-no-title={noTitle ? "1" : "0"}
      data-no-note={noNote ? "1" : "0"}
      aria-hidden={noRoom || undefined}
      className={`flex flex-col overflow-hidden rounded-[1.75rem] ${noTitle ? "p-3" : "p-5"} ${GLASS} ${onePage ? "max-h-full" : "min-h-0 flex-1"} ${noRoom ? "invisible" : ""}`}
    >
      <div ref={headRef} className={`flex shrink-0 flex-col ${noTitle ? "hidden" : ""}`}>
      <div ref={titleRef} className={`mb-3 flex shrink-0 items-center gap-3 ${extra ? "min-h-14" : ""}`}>
        <div className="min-w-0 flex-1 truncate text-base font-bold uppercase tracking-[0.12em] text-foreground/75">{title}</div>
        {(sidePager || headPager) && pages > 1 && (
          <span className="shrink-0 text-base font-semibold tabular-nums text-foreground/75">{current + 1} of {pages}</span>
        )}
        {headPager && pages > 1 && (
          <>
            <button type="button" onClick={() => setPage(current - 1)} disabled={current === 0} aria-label="Previous page"
              className="flex h-14 w-16 shrink-0 items-center justify-center rounded-2xl border-2 border-border active:bg-muted disabled:opacity-40">
              <ChevronLeft className="h-8 w-8" />
            </button>
            <button type="button" onClick={() => setPage(current + 1)} disabled={current >= pages - 1} aria-label="Next page"
              className="flex h-14 w-16 shrink-0 items-center justify-center rounded-2xl border-2 border-border active:bg-muted disabled:opacity-40">
              <ChevronRight className="h-8 w-8" />
            </button>
          </>
        )}
        {extra}
      </div>
      {message && !noNote && (
        <p ref={noteRef} role={alert ? "alert" : undefined} className={`mb-3 line-clamp-2 shrink-0 rounded-2xl px-4 py-2 text-lg font-semibold ${alert ? "bg-destructive/10 text-destructive dark:bg-red-500/20 dark:text-red-200" : "bg-muted/60 text-foreground/80"}`}>
          {message}
        </p>
      )}
      </div>
      {top}
      <div ref={gridRef} className={`min-h-0 overflow-hidden ${onePage ? "" : "flex-1"}`}>
        {items.length === 0 ? empty : noRoom ? null : (
          <div className="flex" style={{ gap: GAP_PX }}>
            <ul
              className="grid min-w-0 flex-1"
              style={{ gap: GAP_PX, gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, gridAutoRows: rowPx }}
            >
              <CoverShapeContext.Provider value={coverShape}>
                {shown.map(item => <li key={keyOf(item)} className="min-w-0">{render(item)}</li>)}
              </CoverShapeContext.Provider>
            </ul>
            {sidePager && pages > 1 && (
              <>
                <button type="button" onClick={() => setPage(current - 1)} disabled={current === 0} aria-label="Previous page" style={{ height: rowPx }}
                  className="flex w-16 shrink-0 items-center justify-center rounded-2xl border-2 border-border active:bg-muted disabled:opacity-40">
                  <ChevronLeft className="h-8 w-8" />
                </button>
                <button type="button" onClick={() => setPage(current + 1)} disabled={current >= pages - 1} aria-label="Next page" style={{ height: rowPx }}
                  className="flex w-16 shrink-0 items-center justify-center rounded-2xl border-2 border-border active:bg-muted disabled:opacity-40">
                  <ChevronRight className="h-8 w-8" />
                </button>
              </>
            )}
          </div>
        )}
      </div>
      {pages > 1 && !sidePager && !headPager && (
      <div className="mt-3 flex shrink-0 items-center gap-3">
        <button type="button" onClick={() => setPage(current - 1)} disabled={current === 0} aria-label="Previous page"
          className="flex h-16 flex-1 items-center justify-center gap-2 rounded-2xl border-2 border-border text-xl font-bold active:bg-muted disabled:opacity-40">
          <ChevronLeft className="h-7 w-7" /> Previous
        </button>
        <span className="w-28 text-center text-lg font-semibold tabular-nums text-foreground/75">{current + 1} of {pages}</span>
        <button type="button" onClick={() => setPage(current + 1)} disabled={current >= pages - 1} aria-label="Next page"
          className="flex h-16 flex-1 items-center justify-center gap-2 rounded-2xl border-2 border-border text-xl font-bold active:bg-muted disabled:opacity-40">
          Next <ChevronRight className="h-7 w-7" />
        </button>
      </div>
      )}
    </section>
    </div>
  );
}

/**
 * Whose playlists: "Everyone", then a chip per person, on one row, 56 px
 * tall. Names longer than a chip allows are cut short; people who don't fit
 * go behind a "More" chip that shows the next few (and then the first ones
 * again), so a chip is never squeezed down to "H…".
 */
const CHIP = "h-14 max-w-[11rem] shrink-0 truncate rounded-2xl px-4 text-lg font-bold";
function PersonChips({ names, who, onPick }: { names: string[]; who: string | null; onPick: (name: string | null) => void }) {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const measureRef = useRef<HTMLDivElement | null>(null);
  const [room, setRoom] = useState<{ across: number; widths: number[] }>({ across: 0, widths: [] });
  const [start, setStart] = useState(0);
  const key = names.join("|");
  const measure = useCallback(() => {
    const box = boxRef.current, ruler = measureRef.current;
    if (!box || !ruler) return;
    const widths = [...ruler.children].map(child => (child as HTMLElement).offsetWidth);
    const across = box.clientWidth;
    setRoom(current => (current.across === across && current.widths.join() === widths.join() ? current : { across, widths }));
  }, []);
  useLayoutEffect(measure, [measure, key]);
  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, [measure]);
  // The ruler holds Everyone, More, then each person.
  const [everyoneW = 0, moreW = 0, ...nameW] = room.widths;
  const gap = 8;
  const from = start < names.length ? start : 0;
  let used = everyoneW;
  let end = from;
  while (end < names.length) {
    const next = used + gap + (nameW[end] ?? 0);
    const needsMore = end + 1 < names.length || from > 0;
    if (next + (needsMore ? gap + moreW : 0) > room.across) break;
    used = next;
    end += 1;
  }
  // Always show at least one person, even on a very narrow panel.
  if (end === from && from < names.length) end = from + 1;
  const paged = end < names.length || from > 0;
  const chip = (label: string, value: string | null) => (
    <button key={label} type="button" onClick={() => onPick(value)} aria-pressed={who === value}
      className={`${CHIP} ${who === value ? "bg-primary text-primary-foreground" : "bg-muted/60 text-foreground active:bg-muted"}`}>
      {label}
    </button>
  );
  return (
    <div ref={boxRef} className="relative flex min-w-0 flex-1 gap-2 overflow-hidden" role="group" aria-label="Whose playlists">
      <div ref={measureRef} aria-hidden className="invisible absolute left-0 top-0 flex gap-2">
        <span className={CHIP}>Everyone</span>
        <span className={`${CHIP} border-2`}>More</span>
        {names.map(name => <span key={name} className={CHIP}>{name}'s</span>)}
      </div>
      {chip("Everyone", null)}
      {names.slice(from, end).map(name => chip(`${name}'s`, name))}
      {paged && (
        <button type="button" onClick={() => setStart(end < names.length ? end : 0)} aria-label="More people"
          className={`${CHIP} border-2 border-border text-foreground active:bg-muted`}>
          More
        </button>
      )}
    </div>
  );
}

type ResultKind = "all" | "tracks" | "artists" | "albums" | "playlists";
const RESULT_KINDS: Array<{ id: ResultKind; label: string }> = [
  { id: "all", label: "All" }, { id: "tracks", label: "Songs" }, { id: "artists", label: "Artists" },
  { id: "albums", label: "Albums" }, { id: "playlists", label: "Playlists" },
];

/** What's on screen under the player. */
type View = "home" | "places" | "rooms";
/** What to start, through the one play endpoint (it switches to a shared play-in-rooms later without the screen changing). */
type PlayWhat =
  | { action: "play"; playlistId?: string; label: string }
  | { action: "play-item"; type: MusicSearchResult["type"]; id: string; name: string; label: string };
/** The line above the list: connecting to a room, what happened, or what went wrong and how to fix it. */
type Status = {
  kind: "busy" | "ok" | "problem"; text: string;
  /** A play that failed: offer the same music on places that work. */
  retry?: { what: PlayWhat; from: Place; after?: () => void };
  /** A Sonos room Spotify can't reach yet: calm, not an error, with a "Fix" button for the one-time steps. */
  setup?: string;
};

/**
 * Places that didn't connect, kept while the page is open (switching tabs
 * doesn't forget them) and for half an hour: they're offered last and not
 * picked by themselves, until Spotify lists them again.
 */
const failedPlaces = new Map<string, number>();
const FAILED_FOR_MS = 30 * 60_000;
function failedNow(): Set<string> {
  const now = Date.now();
  for (const [key, at] of failedPlaces) if (now - at > FAILED_FOR_MS) failedPlaces.delete(key);
  return new Set(failedPlaces.keys());
}

export function MusicTab({ webPlayback }: { webPlayback?: WebPlayback | null } = {}) {
  const [state, setState] = useState<MusicState | null>(null);
  const [offline, setOffline] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  /** The Sonos room whose one-time Spotify set-up steps are open ("Fix Sport Court"). */
  const [fixRoom, setFixRoom] = useState<string | null>(null);
  const [volume, setVolume] = useState<number | null>(null);
  const [view, setView] = useState<View>("home");
  // Something chosen with nowhere to play it yet: the place list plays it once a place is picked.
  const [waiting, setWaiting] = useState<{ label: string; play: (place: Place) => Promise<void>; roomsOnly?: boolean } | null>(null);
  const [chosenKey, setChosenKey] = useState<string | null>(() => readLastPlace());
  // Sonos rooms (where the music plays), when the household connected Sonos.
  const sonos = useSonosRooms();
  const [resultKind, setResultKind] = useState<ResultKind>("all");
  const [playingKey, setPlayingKey] = useState<string | null>(null);
  // Whose playlists to show ("Holden's"), when a parent tagged them in Settings.
  const [person, setPerson] = useState<string | null>(null);
  const [, setFailedTick] = useState(0);
  const lastProblem = useRef<string | null>(null);
  const draggingVolume = useRef(false);
  const searchInput = useRef<HTMLInputElement>(null);
  const search = useMusicSearch("/api/kiosk/music/search");
  const [searchFocused, setSearchFocused] = useState(false);
  const tabRef = useRef<HTMLDivElement | null>(null);
  const [tabSize, setTabSize] = useState({ width: 800, height: 1000 });
  useLayoutEffect(() => {
    const element = tabRef.current;
    if (!element) return;
    const measure = () => setTabSize(current => (current.width === element.clientWidth && current.height === element.clientHeight
      ? current : { width: element.clientWidth, height: element.clientHeight }));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  });

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/kiosk/music", { cache: "no-store" });
      if (!response.ok) throw new Error(String(response.status));
      const next = await response.json() as MusicState;
      setState(next);
      setOffline(false);
      if (!draggingVolume.current) {
        const speaker = next.nowPlaying?.speaker ?? next.speakers.find(s => s.isActive) ?? null;
        setVolume(speaker?.volumePercent ?? null);
      }
    } catch {
      setOffline(true);
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [load]);

  // "Playing on…" and problems clear themselves; "Connecting…" stays until the answer.
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    setSlow(false);
    if (status?.kind === "busy") {
      const timer = window.setTimeout(() => setSlow(true), SLOW_MS);
      return () => window.clearTimeout(timer);
    }
    if (!status) return;
    const timer = window.setTimeout(() => setStatus(null), status.kind === "ok" ? OK_MS : status.retry ? RETRY_MS : PROBLEM_MS);
    return () => window.clearTimeout(timer);
  }, [status]);

  // New results: start on All.
  useEffect(() => { if (search.results) setResultKind("all"); }, [search.results]);

  /** One Spotify command. Resolves to null when it worked, else what to tell the family. */
  const send = useCallback(async (action: string, body: object = {}): Promise<string | null> => {
    setBusy(action);
    try {
      const response = await fetch(`/api/kiosk/music/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const answer = await response.json().catch(() => null) as { ok?: boolean; error?: string; problem?: string } | null;
      lastProblem.current = answer?.problem ?? null;
      return response.ok && answer?.ok === true ? null : answer?.error ?? "Spotify isn't available right now. Try again in a moment.";
    } catch {
      lastProblem.current = "offline";
      return "No connection. Check the tablet's Wi-Fi, then try again.";
    } finally {
      setBusy(null);
      // Spotify takes a moment to reflect a change.
      window.setTimeout(() => void load(), 700);
    }
  }, [load]);

  /** A quick command (pause, skip…): only a problem is worth a line. */
  const quick = useCallback(async (action: string, body: object = {}) => {
    const problem = await send(action, body);
    if (problem) setStatus({ kind: "problem", text: problem });
  }, [send]);

  const spotifyNow = state?.nowPlaying ?? null;
  const progress = useProgress(spotifyNow);

  if (state === null) {
    return offline
      ? <Panel><p className="py-3 text-xl text-foreground/75">Spotify isn't available right now.</p></Panel>
      : <Panel><Loader2 className="h-8 w-8 animate-spin text-foreground/75" /></Panel>;
  }

  if (state.problem && BLOCKING.has(state.problem)) {
    return (
      <Panel className="flex flex-col items-center gap-4 py-12 text-center">
        <Music className="h-14 w-14 text-foreground/75" />
        <p className="max-w-lg text-2xl font-semibold text-foreground">{state.message}</p>
      </Panel>
    );
  }

  const speakers = state.speakers;
  const activeSpeaker = spotifyNow?.speaker ?? speakers.find(speaker => speaker.isActive) ?? null;
  // Spotify down or rate-limited: say so, and don't offer controls that can't work.
  const outage = state.problem !== null || offline;
  const playingHere = !!webPlayback?.deviceId && activeSpeaker?.id === webPlayback.deviceId;
  const searching = search.query.trim().length >= 2;
  const webProblem = webPlayback?.problem ? WEB_PLAYBACK_MESSAGES[webPlayback.problem] : null;

  const rooms = sonos.available ? sonos.state?.rooms ?? [] : [];
  const groups = sonos.available ? sonos.state?.groups ?? [] : [];
  const allPlaces = outage ? [] : placesFrom(rooms, groups, speakers, !!webPlayback);
  // A place that didn't connect counts again once Spotify lists it.
  const failed = new Set([...failedNow()].filter(key => !allPlaces.find(place => place.key === key)?.ready));
  const places = allPlaces
    .map((place, index) => ({ place, index }))
    .sort((a, b) => placeRank(a.place, failed) - placeRank(b.place, failed) || a.index - b.index)
    .map(({ place }) => place);
  const noPlaces = !outage && places.length === 0 && !activeSpeaker;

  // ── where the music is now ──
  // Spotify playing on a speaker that's a Sonos room means those Sonos rooms;
  // with Spotify quiet, a Sonos group playing something of its own.
  const roomOfSpeaker = (speaker: MusicSpeaker) => rooms.find(room => placeName(room.name) === placeName(speaker.name));
  const spotifyGroup = activeSpeaker
    ? (() => { const room = roomOfSpeaker(activeSpeaker); return room ? groups.find(group => group.roomIds.includes(room.id)) ?? null : null; })()
    : null;
  const sonosOnlyGroup = !activeSpeaker
    ? groups.find(group => group.playback === "playing") ?? groups.find(group => group.playback === "paused" && group.nowPlaying) ?? null
    : null;
  const liveGroup = spotifyGroup ?? sonosOnlyGroup;
  const currentPlace: Place | null = playingHere
    ? places.find(place => place.here) ?? null
    : liveGroup ? groupPlace(liveGroup, rooms)
    : activeSpeaker ? places.find(place => place.deviceId === activeSpeaker.id)
      ?? { key: `speaker:${activeSpeaker.id}`, name: activeSpeaker.name, detail: "Spotify speaker", type: activeSpeaker.type, roomIds: null, deviceId: activeSpeaker.id }
    : null;
  /**
   * Where the next thing plays: where music is now, else the place picked
   * last on this screen, else the household's default place (Settings →
   * Voice), else the only place. A place that didn't connect isn't picked by
   * itself; the list of places asks instead, with the ones that work first.
   */
  const usable = (place: Place | undefined) => (place && !failed.has(place.key) ? place : undefined);
  const defaultName = state.defaultPlace ? placeName(state.defaultPlace) : null;
  const target: Place | null = usable(currentPlace ?? undefined)
    ?? usable(places.find(place => place.key === chosenKey))
    ?? (defaultName ? usable(places.find(place => (place.key === "everywhere" ? defaultName === "everywhere" : placeName(place.name) === defaultName))) : undefined)
    ?? (places.length === 1 ? usable(places[0]) ?? null : null);

  // What the player shows: Spotify's view, else what the Sonos group plays by itself.
  const sonosOwn = !spotifyNow && sonosOnlyGroup?.nowPlaying ? sonosOnlyGroup : null;
  const shown = spotifyNow
    ? { title: spotifyNow.title, subtitle: spotifyNow.subtitle, imageUrl: spotifyNow.imageUrl, isPlaying: spotifyNow.isPlaying }
    : sonosOwn?.nowPlaying
      ? { title: sonosOwn.nowPlaying.title, subtitle: sonosOwn.nowPlaying.subtitle, imageUrl: sonosOwn.nowPlaying.imageUrl, isPlaying: sonosOwn.playback === "playing" }
      : null;

  // Volume for where it's playing: the Sonos group's own volume (Spotify often
  // can't set a Sonos speaker's), else the Spotify speaker's.
  const volumeGroup = liveGroup && liveGroup.volume !== null ? liveGroup : null;
  const volumeNow = volumeGroup ? volumeGroup.volume : (!outage && activeSpeaker?.supportsVolume ? volume : null);

  const remember = (place: Place) => { if (place.key) { rememberPlace(place.key); setChosenKey(place.key); } };

  /** "This computer": the Web Playback SDK, only on a browser also signed in to HomeHub. */
  const startHere = async (): Promise<string | null> => {
    if (!webPlayback) return null;
    const deviceId = await webPlayback.start();
    if (!deviceId) setStatus({ kind: "problem", text: (webPlayback.problem && WEB_PLAYBACK_MESSAGES[webPlayback.problem]) || "This computer couldn't start Spotify." });
    return deviceId;
  };

  /**
   * Starts something on a place, saying "Connecting to the Sport Court…" while
   * a room wakes up, then what really happened. Everything goes through the
   * one play endpoint with the place's rooms or speaker.
   */
  const playIn = async (place: Place, what: PlayWhat, after?: () => void): Promise<boolean> => {
    // Already playing there through Spotify: no regrouping or waking needed.
    const alreadyThere = !!activeSpeaker && currentPlace?.key === place.key && !sonosOwn;
    let at: object = {};
    if (!alreadyThere) {
      if (place.here) {
        const deviceId = await startHere();
        if (!deviceId) return false;
        at = { deviceId };
      } else {
        at = place.roomIds ? { roomIds: place.roomIds } : { deviceId: place.deviceId };
      }
    }
    setStatus(alreadyThere ? null : { kind: "busy", text: `Connecting to ${place.name}…` });
    const { label: _label, action, ...rest } = what;
    const problem = await send(action, { ...rest, ...at });
    if (problem) {
      // Spotify can't reach that room: say so in one short line, offer it last
      // from now on, and offer the places that do work right under the message.
      const unreachable = lastProblem.current === "spotify_not_found" && !!place.roomIds;
      if (unreachable) {
        failedPlaces.set(place.key, Date.now()); setFailedTick(tick => tick + 1);
        // Back to the player, where the line offers places that work and "Fix <room>".
        setView("home"); setWaiting(null);
      }
      setStatus({ kind: "problem", text: problem, retry: alreadyThere ? undefined : { what, from: place, after }, setup: unreachable ? place.name : undefined });
      return false;
    }
    if (failedPlaces.delete(place.key)) setFailedTick(tick => tick + 1);
    remember(place);
    setStatus({ kind: "ok", text: what.label === MOVED ? `Playing on ${place.name}` : `Playing ${what.label} on ${place.name}` });
    after?.();
    return true;
  };

  /** Done choosing: put the keyboard and any list away so the player shows what's on. */
  const finishPlay = () => {
    search.clear();
    searchInput.current?.blur();
    setView("home");
    setWaiting(null);
  };

  /** The same music on another place, from the problem line's buttons. */
  const retryOn = async (place: Place) => {
    const retry = status?.retry;
    if (!retry) return;
    setPlayingKey(place.key);
    try { await playIn(place, retry.what, retry.after); } finally { setPlayingKey(null); }
  };

  /** Plays now if it's clear where, else asks with the list of places. */
  const playSomewhere = async (what: PlayWhat, after: () => void = finishPlay): Promise<boolean> => {
    if (noPlaces) { setStatus({ kind: "problem", text: NO_SPEAKERS }); return false; }
    if (target) return playIn(target, what, after);
    setStatus(null);
    setWaiting({ label: what.label, play: async place => { await playIn(place, what, after); } });
    setView("places");
    searchInput.current?.blur();
    return false;
  };

  const closeList = () => { setView("home"); setWaiting(null); };

  const playResult = async (result: MusicSearchResult) => {
    const key = `${result.type}:${result.id}`;
    setPlayingKey(key);
    try {
      // The name lets the server play a Sonos Favorite of the same name when Spotify can't reach a room.
      // Once it plays (here, or on the place picked next), the search and keyboard go away.
      await playSomewhere({ action: "play-item", type: result.type, id: result.id, name: result.name, label: result.name });
    } finally {
      setPlayingKey(null);
    }
  };

  const playPlaylist = async (playlist: MusicPlaylist) => {
    setPlayingKey(`playlist:${playlist.id}`);
    try { await playSomewhere({ action: "play", playlistId: playlist.id, label: playlist.name }); } finally { setPlayingKey(null); }
  };

  /** A Sonos Favorite plays on Sonos rooms only: where Sonos is now or was last, else ask for a room. */
  const playFavorite = async (favorite: SonosFavorite) => {
    const play = async (place: Place) => {
      if (!place.roomIds) return;
      setPlayingKey(`sonos:${favorite.id}`);
      setStatus({ kind: "busy", text: `Starting ${favorite.name} on ${place.name}…` });
      const problem = await sonos.send("favorite", { roomIds: place.roomIds, kind: favorite.kind, id: favorite.id });
      setPlayingKey(null);
      if (problem) { setStatus({ kind: "problem", text: problem }); return; }
      remember(place);
      setStatus({ kind: "ok", text: `Playing ${favorite.name} on ${place.name}` });
      closeList();
    };
    const roomTarget = target?.roomIds ? target : null;
    if (roomTarget) { await play(roomTarget); return; }
    setWaiting({ label: favorite.name, play, roomsOnly: true });
    setView("places");
  };

  /**
   * Picking a place: music that's playing moves there (like choosing a device
   * in the Spotify app); with nothing playing, it's where the next thing plays.
   */
  const choosePlace = async (place: Place) => {
    if (waiting) { await waiting.play(place); return; }
    if (currentPlace?.key === place.key) { closeList(); return; }
    if (activeSpeaker && shown) {
      setPlayingKey(place.key);
      try {
        if (place.here) {
          setStatus({ kind: "busy", text: "Moving the music to this computer…" });
          const deviceId = await startHere();
          if (!deviceId) return;
          const response = await fetch("/api/spotify/player/command/transfer", {
            method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ deviceId }),
          }).catch(() => null);
          const answer = await response?.json().catch(() => null) as { ok?: boolean; error?: string } | null;
          if (!response?.ok || answer?.ok !== true) { setStatus({ kind: "problem", text: answer?.error ?? "Spotify isn't available right now." }); return; }
          remember(place);
          setStatus({ kind: "ok", text: "Playing on this computer" });
          window.setTimeout(() => void load(), 700);
        } else if (place.roomIds) {
          // Spotify picks up where it was, on those rooms (grouped exactly as chosen).
          if (!(await playIn(place, { action: "play", label: MOVED }))) return;
        } else {
          setStatus({ kind: "busy", text: `Moving the music to ${place.name}…` });
          const problem = await send("transfer", { deviceId: place.deviceId });
          if (problem) { setStatus({ kind: "problem", text: problem }); return; }
          remember(place);
          setStatus({ kind: "ok", text: `Playing on ${place.name}` });
        }
        closeList();
      } finally {
        setPlayingKey(null);
      }
      return;
    }
    if (sonosOwn && place.roomIds && (place.key === "everywhere" || place.roomIds.length === 1)) {
      // Something Sonos plays by itself (radio, a favorite) moves within Sonos.
      setPlayingKey(place.key);
      setStatus({ kind: "busy", text: `Moving the music to ${place.name}…` });
      const problem = place.key === "everywhere"
        ? await sonos.send("everywhere", { roomId: sonosOwn.coordinatorId })
        : await sonos.send("move", { roomId: sonosOwn.coordinatorId, toRoomId: place.roomIds[0] });
      setPlayingKey(null);
      if (problem) { setStatus({ kind: "problem", text: problem }); return; }
      remember(place);
      setStatus({ kind: "ok", text: `Playing on ${place.name}` });
      closeList();
      return;
    }
    // Nothing playing: this is where the next song or playlist goes.
    remember(place);
    setStatus({ kind: "ok", text: `Next music plays on ${place.name}` });
    closeList();
  };

  const togglePlay = () => {
    if (sonosOwn) {
      const playing = sonosOwn.playback === "playing";
      sonos.setState(prev => prev && { ...prev, groups: prev.groups.map(g => (g.id === sonosOwn.id ? { ...g, playback: playing ? "paused" : "playing" } : g)) });
      void sonos.send(playing ? "pause" : "play", { roomId: sonosOwn.coordinatorId }).then(problem => { if (problem) setStatus({ kind: "problem", text: problem }); });
      return;
    }
    if (spotifyNow?.isPlaying) {
      setState(current => current && current.nowPlaying ? { ...current, nowPlaying: { ...current.nowPlaying, isPlaying: false } } : current);
      void quick("pause");
      return;
    }
    // Nothing active: pick up the music where it was, on the target (or ask where).
    if (!activeSpeaker) { void playSomewhere({ action: "play", label: MOVED }); return; }
    setState(current => current && current.nowPlaying ? { ...current, nowPlaying: { ...current.nowPlaying, isPlaying: true } } : current);
    void quick("play", { deviceId: null });
  };

  const skip = () => {
    if (sonosOwn) { void sonos.send("next", { roomId: sonosOwn.coordinatorId }).then(problem => { if (problem) setStatus({ kind: "problem", text: problem }); }); return; }
    void quick("next");
  };

  const setVolumeTo = (percent: number) => {
    const clamped = Math.max(0, Math.min(100, Math.round(percent)));
    if (volumeGroup) {
      sonos.setState(prev => prev && { ...prev, groups: prev.groups.map(g => (g.id === volumeGroup.id ? { ...g, volume: clamped } : g)) });
      void sonos.send("volume", { roomId: volumeGroup.coordinatorId, percent: clamped }).then(problem => { if (problem) setStatus({ kind: "problem", text: problem }); });
      return;
    }
    setVolume(clamped);
    void quick("volume", { percent: clamped });
  };

  const openPlaces = () => {
    if (view === "places" && !waiting) { closeList(); return; }
    setWaiting(null);
    setView("places");
    search.clear();
    searchInput.current?.blur();
  };

  // ── the area under the player: places, rooms, search results or playlists ──
  let area: React.ReactNode;
  const closeButton = (label: string, onClick: () => void) => (
    <button type="button" onClick={onClick} aria-label={label} className="flex h-14 items-center gap-2 rounded-2xl bg-primary px-5 text-lg font-bold text-primary-foreground active:scale-95">
      <X className="h-6 w-6" /> Close
    </button>
  );
  const listOpen = (view === "places" && !outage) || (view === "rooms" && sonos.available);
  if (view === "places" && !outage) {
    const options = waiting?.roomsOnly ? places.filter(place => place.roomIds) : places;
    area = (
      <PagedArea
        title={waiting ? `Where should ${waiting.label} play?` : "Play on"}
        resetKey={`places|${waiting?.label ?? ""}`}
        items={options}
        keyOf={place => place.key}
        extra={(
          <>
            {sonos.available && (
              <button type="button" onClick={() => { setWaiting(null); setView("rooms"); }} aria-label="Rooms: group and ungroup Sonos rooms"
                className="flex h-14 shrink-0 items-center gap-2 rounded-2xl border-2 border-border px-4 text-lg font-bold active:bg-muted">
                <SlidersHorizontal className="h-6 w-6" /> Rooms
              </button>
            )}
            {closeButton("Close the list of places", closeList)}
          </>
        )}
        empty={<p className="px-2 py-3 text-xl text-foreground/75">Open Spotify on a speaker, TV or phone and it will show up here.</p>}
        render={place => {
          const isNow = currentPlace?.key === place.key;
          const isTarget = !isNow && !currentPlace && target?.key === place.key;
          return (
            <Tile
              label={waiting ? `Play ${waiting.label} on ${place.name}` : isNow ? `${place.name}, playing now` : `Play on ${place.name}`}
              Icon={placeIcon(place)}
              title={place.name}
              detail={isNow ? "Playing now" : isTarget ? "Plays here next" : placeDetail(place, failed)}
              selected={isNow || isTarget}
              busy={playingKey === place.key || (place.here && webPlayback?.status === "starting")}
              disabled={busy !== null || playingKey !== null}
              onClick={() => void choosePlace(place)}
            />
          );
        }}
      />
    );
  } else if (view === "rooms" && sonos.available) {
    area = <SonosRooms sonos={sonos} onClose={() => setView(outage ? "home" : "places")} />;
  } else if (searching && !outage) {
    const results = search.results;
    const top = search.top;
    const topKey = top ? `${top.type}:${top.id}` : "";
    const everything = results
      ? [...results.tracks, ...results.artists, ...results.albums, ...results.playlists].filter(item => `${item.type}:${item.id}` !== topKey)
      : [];
    // A short tab (a landscape tablet or laptop, or the keyboard up) can't give
    // the Top result its own big card and still show a page of results: it
    // becomes the first row instead, and the explicit note keeps to one line.
    const tight = tabSize.height < TIGHT_RESULTS_MAX_H;
    const topCard = resultKind === "all" && !!top && !tight;
    const items = !results ? [] : resultKind === "all" ? (top && !topCard ? [top, ...everything] : everything) : results[resultKind];
    const covers = resultKind === "artists" || resultKind === "albums" || resultKind === "playlists";
    const fullHidden = hiddenExplicitNote(results, search.allowExplicit);
    const hidden = fullHidden && tight ? fullHidden.replace(/\.\s.*$/, ".") : fullHidden;
    const label = (item: MusicSearchResult) =>
      `Play ${resultKindLabel(item.type).toLowerCase()} ${item.name}${item.type === "track" || item.type === "album" ? ` by ${item.subtitle}` : ""}`;
    area = (
      <PagedArea
        title={!results || search.empty ? <span className="flex items-center gap-2"><Search className="h-5 w-5" /> Search</span> : (
          <span className="flex gap-2 normal-case tracking-normal" role="tablist" aria-label="Kind of result">
            {RESULT_KINDS.map(kind => {
              const count = kind.id === "all" ? everything.length + (top ? 1 : 0) : results[kind.id].length;
              return (
                <button
                  key={kind.id}
                  type="button"
                  role="tab"
                  aria-selected={resultKind === kind.id}
                  disabled={count === 0}
                  onClick={() => setResultKind(kind.id)}
                  className={`h-14 min-w-0 rounded-2xl px-4 text-lg font-bold disabled:opacity-35 ${resultKind === kind.id ? "bg-primary text-primary-foreground" : "bg-muted/60 text-foreground active:bg-muted"}`}
                >
                  {kind.label}
                </button>
              );
            })}
          </span>
        )}
        message={search.message ?? (search.empty && !search.loading ? `Nothing found for "${search.query.trim()}".${hidden ? " Explicit songs are hidden." : ""}` : hidden)}
        alert={!!search.message}
        resetKey={`${search.query}|${resultKind}`}
        titleOptional
        items={items}
        keyOf={item => `${item.type}:${item.id}`}
        size={covers ? COVER_TILE : ROW_TILE}
        maxColumns={covers ? 4 : 3}
        top={topCard && top ? (
          <button
            type="button"
            aria-label={`Top result: ${label(top)}`}
            onClick={() => void playResult(top)}
            disabled={busy !== null || playingKey !== null}
            className="mb-3 flex h-28 shrink-0 items-center gap-4 rounded-2xl border-2 border-primary/40 bg-primary/10 p-3 text-left active:bg-primary/20 disabled:opacity-60"
          >
            <Art src={top.imageUrl} round={top.type === "artist"} Icon={resultIcon(top.type)} className="h-[5.5rem] w-[5.5rem] shadow-md" />
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-bold uppercase tracking-[0.12em] text-foreground/70">Top result</span>
              <span className="block truncate text-2xl font-bold leading-tight text-foreground">{top.name}</span>
              <span className="flex items-center gap-1.5 text-lg text-foreground/75">
                {top.explicit && <span className="shrink-0 rounded bg-foreground/15 px-1.5 text-sm font-bold text-foreground" aria-label="Explicit">E</span>}
                <span className="truncate">{resultDetail(top)}</span>
              </span>
            </span>
            <span className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-md">
              {playingKey === topKey ? <Loader2 className="h-8 w-8 animate-spin" /> : <Play className="ml-1 h-8 w-8" fill="currentColor" />}
            </span>
          </button>
        ) : undefined}
        empty={search.loading
          ? <Loader2 className="m-4 h-8 w-8 animate-spin text-foreground/60" />
          : search.message ? (
            <button type="button" onClick={search.search} className="flex h-16 items-center gap-3 rounded-2xl bg-primary px-6 text-xl font-bold text-primary-foreground active:scale-95">
              <Search className="h-6 w-6" /> Try again
            </button>
          ) : null}
        render={item => covers ? (
          <CoverTile
            label={label(item)}
            Icon={resultIcon(item.type)}
            image={item.imageUrl}
            round={item.type === "artist"}
            title={item.name}
            detail={item.type === "artist" ? "Artist" : item.subtitle.replace(/^Playlist · /, "")}
            busy={playingKey === `${item.type}:${item.id}`}
            disabled={busy !== null || playingKey !== null}
            onClick={() => void playResult(item)}
          />
        ) : (
          <Tile
            label={label(item)}
            Icon={resultIcon(item.type)}
            image={item.imageUrl}
            round={item.type === "artist"}
            title={item.name}
            detail={resultKind === "all" ? `${!topCard && `${item.type}:${item.id}` === topKey ? "Top result · " : ""}${resultDetail(item)}` : item.type === "artist" ? "Artist" : item.subtitle.replace(/^Playlist · /, "")}
            badge={item.explicit ? "E" : undefined}
            busy={playingKey === `${item.type}:${item.id}`}
            disabled={busy !== null || playingKey !== null}
            onClick={() => void playResult(item)}
          />
        )}
      />
    );
  } else {
    // With Sonos connected, the household's Sonos Favorites sit beside the Spotify playlists.
    const favorites = sonos.available ? sonos.state?.favorites ?? [] : [];
    // Whose playlists: a parent tags them in Settings; "Holden's" shows only his.
    const tagged = [...new Set(state.playlists.flatMap(item => item.people ?? []))].sort((a, b) => a.localeCompare(b));
    const who = person && tagged.includes(person) ? person : null;
    const listItems: Array<{ spotify: MusicPlaylist } | { sonos: SonosFavorite }> = who
      ? state.playlists.filter(item => item.people?.includes(who)).map(item => ({ spotify: item }))
      : [...state.playlists.map(item => ({ spotify: item })), ...favorites.map(item => ({ sonos: item }))];
    area = (
      <PagedArea
        // Tagged playlists: the people are the title row (one row, names cut short rather than wrapped), so the tiles keep their room.
        title={tagged.length > 0 ? (
          <span className="flex items-center gap-2 normal-case tracking-normal">
            <ListMusic className="h-6 w-6 shrink-0" aria-hidden />
            <PersonChips names={tagged} who={who} onPick={setPerson} />
          </span>
        ) : <span className="flex items-center gap-2"><ListMusic className="h-5 w-5" /> Your playlists</span>}
        resetKey={`playlists|${who ?? ""}`}
        titleOptional
        items={listItems}
        size={COVER_TILE}
        maxColumns={4}
        keyOf={item => ("sonos" in item ? `sonos:${item.sonos.kind}:${item.sonos.id}` : item.spotify.id)}
        empty={<p className="px-2 py-3 text-xl text-foreground/75">{outage ? "Playlists will be back when Spotify is." : "No playlists yet. Search for something above."}</p>}
        render={item => "sonos" in item ? (
          <CoverTile
            label={`Play ${item.sonos.name}, a Sonos Favorite`}
            Icon={item.sonos.kind === "playlist" ? ListMusic : Speaker}
            image={item.sonos.imageUrl}
            title={item.sonos.name}
            detail={item.sonos.kind === "playlist" ? "Sonos playlist" : "Sonos Favorite"}
            busy={playingKey === `sonos:${item.sonos.id}`}
            disabled={busy !== null || playingKey !== null}
            onClick={() => void playFavorite(item.sonos)}
          />
        ) : ((playlist: MusicPlaylist) => (
          <CoverTile
            label={`Play ${playlist.name}`}
            Icon={ListMusic}
            image={playlist.imageUrl}
            title={playlist.name}
            detail={!who && playlist.people?.length ? `${playlist.people.join(" & ")}'s` : playlist.trackCount !== null ? `${playlist.trackCount} songs` : "Playlist"}
            busy={playingKey === `playlist:${playlist.id}`}
            disabled={outage || busy !== null || playingKey !== null}
            onClick={() => void playPlaylist(playlist)}
          />
        ))(item.spotify)}
      />
    );
  }

  // Landscape screens with the height for it (laptops, monitors, a sideways
  // tablet) put the full player on the left and the search and list on the
  // right. Otherwise everything stacks, and while searching or choosing a
  // place (or with the keyboard up, or on a short screen) the player shrinks
  // to one strip so the list gets the room. Nothing ever scrolls. The same
  // elements are kept in both layouts, so the search box never loses focus
  // when the keyboard opens.
  const { width: tabWidth, height: tabHeight } = tabSize;
  const landscape = tabWidth >= SIDE_BY_SIDE_MIN_W && tabWidth > tabHeight * 1.2;
  const sideBySide = landscape && tabHeight >= SIDE_BY_SIDE_MIN_H;
  // Landscape but very short (the tablet's keyboard up): the search box and
  // the player strip share the top row, so the controls stay one tap away
  // while typing and the list keeps everything under them.
  const wideShort = landscape && !sideBySide;
  const compact = !sideBySide && (searching || searchFocused || listOpen || tabHeight < FULL_PLAYER_MIN_H);
  const shortSide = sideBySide && tabHeight < SIDE_FULL_PLAYER_MIN_H;
  const hidePlayer = !sideBySide && !wideShort && (((searching || listOpen) && tabHeight < PLAYER_HIDES_MAX_H) || (searchFocused && tabHeight < PLAYER_HIDES_FOCUSED_MAX_H));
  const searchSpot = sideBySide ? "col-start-2 row-start-1" : wideShort ? "col-start-1 row-start-1 self-stretch" : "";
  const playerSpot = sideBySide ? "col-start-1 row-span-2 row-start-1 self-start" : wideShort ? "col-start-2 row-start-1" : "";
  const PlaceIcon = placeIcon(currentPlace ?? target);
  const placesOpen = view === "places" || view === "rooms";
  const playBusy = busy === "play" || busy === "pause";
  const canSkip = sonosOwn ? true : !!spotifyNow?.canSkip;

  // Where it's playing (or will), always one tap from changing it.
  const whereText = outage && !sonos.available ? "Can't reach Spotify right now"
    : currentPlace ? currentPlace.name
    : target ? target.name
    : noPlaces ? "No speakers are on" : "Choose where to play";
  const whereLead = currentPlace ? (shown?.isPlaying ? "Playing on" : "Paused on") : target ? "Plays on" : "";

  const statusLine = status ?? (webProblem ? { kind: "problem" as const, text: webProblem } : null);
  // A play that failed offers the same music on places that work (not while the list of places is open: it's right there).
  const retry = statusLine?.kind === "problem" && status?.retry && view === "home" ? status.retry : null;
  // Beside the message on a very short landscape screen (the keyboard up) there's room for two buttons with readable names:
  // with "Fix <room>" showing, the places that work are one tap further, under "Pick another place".
  const instead = retry ? places.filter(place => place.ready && place.key !== retry.from.key && !failed.has(place.key)).slice(0, wideShort && status?.setup ? 0 : 2) : [];
  const message = statusLine ? splitMessage(statusLine.text) : null;
  const statusBanner = statusLine && message && (
    <div
      role={statusLine.kind === "problem" ? "alert" : "status"}
      // Solid enough at night that the photo doesn't show through the words.
      className={`flex min-h-16 shrink-0 items-start gap-x-3 gap-y-2 rounded-2xl px-5 py-3 backdrop-blur-2xl ${wideShort ? "" : "flex-wrap"} ${statusLine.kind === "problem"
        ? (status?.setup ? "bg-amber-100 text-amber-950 dark:bg-amber-950/85 dark:text-amber-50" : "bg-red-100 text-red-900 dark:bg-red-950/85 dark:text-red-100")
        : statusLine.kind === "ok" ? "bg-emerald-100 text-emerald-900 dark:bg-emerald-950/85 dark:text-emerald-100"
        : "bg-white/80 text-foreground dark:bg-neutral-900/80"}`}
    >
      <span className="flex h-10 shrink-0 items-center">
        {statusLine.kind === "busy" ? <Loader2 className="h-7 w-7 animate-spin text-primary" />
          : statusLine.kind === "ok" ? <CheckCircle2 className="h-7 w-7" /> : <AlertCircle className="h-7 w-7" />}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1 py-1.5">
        {statusLine.kind === "problem" ? (
          <>
            {/* One short line saying what went wrong, then what fixes it, never cut off. */}
            <p className={`text-xl font-bold leading-snug ${wideShort ? "truncate" : ""}`}>{message.head}</p>
            {/* With the keyboard up on a landscape tablet there's room for one line of each; all of it comes back when the keyboard goes. */}
            {message.rest && <p className={`text-base font-medium leading-snug ${wideShort ? "line-clamp-1" : ""}`}>{message.rest}</p>}
          </>
        ) : (
          <p className="line-clamp-2 text-xl font-semibold leading-snug">
            {statusLine.text}
            {statusLine.kind === "busy" && slow && <span className="font-normal text-foreground/75"> Waking a speaker can take up to 20 seconds.</span>}
          </p>
        )}
      </div>
      {statusLine.kind !== "busy" && status && (
        <button type="button" aria-label="Dismiss" onClick={() => setStatus(null)} className="order-2 -my-1 flex h-14 w-14 shrink-0 items-center justify-center rounded-full active:bg-black/10">
          <X className="h-6 w-6" />
        </button>
      )}
      {/* Under the message, the banner's full width, so place names are cut short as little as possible; beside it on a very short landscape screen. */}
      {retry && (
        // With "Fix <room>" there are up to four buttons: they wrap to a second row rather than cutting every place name down to "Play on…".
        <div className={`flex min-w-0 gap-2 ${wideShort ? "order-1 max-w-[50%] shrink-0 self-center" : "order-3 basis-full flex-wrap sm:pl-[3.25rem]"}`}>
          {instead.map(place => {
            const Icon = placeIcon(place);
            return (
              <button key={place.key} type="button" onClick={() => void retryOn(place)} disabled={busy !== null || playingKey !== null}
                aria-label={`Play ${retry.what.label === MOVED ? "the music" : retry.what.label} on ${place.name} instead`}
                className="flex h-14 min-w-0 max-w-full items-center gap-2 rounded-2xl bg-primary px-4 text-lg font-bold text-primary-foreground active:scale-95 disabled:opacity-60">
                {playingKey === place.key ? <Loader2 className="h-6 w-6 shrink-0 animate-spin" /> : <Icon className="h-6 w-6 shrink-0" />}
                <span className="truncate">Play on {place.name}</span>
              </button>
            );
          })}
          {status?.setup && (
            <button type="button" onClick={() => setFixRoom(status.setup ?? null)}
              className="flex h-14 min-w-0 shrink items-center gap-2 rounded-2xl border-2 border-current/30 px-4 text-lg font-bold active:bg-black/10">
              <span className="truncate">Fix {status.setup}</span>
            </button>
          )}
          <button type="button"
            onClick={() => { setWaiting({ label: retry.what.label, play: async place => { await playIn(place, retry.what, retry.after); } }); setView("places"); setStatus(null); }}
            className="flex h-14 shrink-0 items-center gap-2 whitespace-nowrap rounded-2xl border-2 border-current/30 px-4 text-lg font-bold active:bg-black/10">
            {instead.length ? "Other places" : "Pick another place"}
          </button>
        </div>
      )}
    </div>
  );

  const whereButton = (big: boolean) => (
    <button
      type="button"
      onClick={openPlaces}
      disabled={outage && !sonos.available}
      aria-expanded={placesOpen}
      aria-label={`${whereLead ? `${whereLead} ` : ""}${whereText}. Change where music plays`}
      className={big
        ? "flex min-h-16 w-full items-center gap-3 rounded-2xl border-2 border-primary/40 bg-primary/10 px-4 text-left active:bg-primary/20 disabled:opacity-60"
        : "flex h-16 min-w-0 max-w-[45%] shrink items-center gap-2 rounded-2xl border-2 border-primary/40 bg-primary/10 px-3 text-left active:bg-primary/20 disabled:opacity-60"}
    >
      <PlaceIcon className={`${big ? "h-8 w-8" : "h-7 w-7"} shrink-0 text-primary`} />
      <span className="min-w-0 flex-1">
        {big && whereLead && <span className="block text-sm font-bold uppercase tracking-[0.12em] text-foreground/70">{whereLead}</span>}
        <span className={`block truncate font-bold text-foreground ${big ? "text-xl" : "text-lg"}`}>{whereText}</span>
      </span>
      <span className={`shrink-0 rounded-xl bg-primary font-bold text-primary-foreground ${big ? "px-4 py-2 text-base" : "px-2.5 py-1 text-sm"}`}>
        {placesOpen ? "Close" : "Change"}
      </span>
    </button>
  );

  const volumeRow = volumeNow !== null && (
    <div className="flex items-center gap-4">
      <button type="button" aria-label="Quieter" onClick={() => setVolumeTo(volumeNow - VOLUME_STEP)} className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full border-2 border-border active:bg-muted">
        <Volume1 className="h-7 w-7" />
      </button>
      <input
        type="range"
        min={0}
        max={100}
        step={1}
        value={volumeNow}
        aria-label={currentPlace ? `Volume on ${currentPlace.name}` : "Volume"}
        onPointerDown={() => { draggingVolume.current = true; }}
        onChange={event => {
          const value = Number(event.target.value);
          if (volumeGroup) sonos.setState(prev => prev && { ...prev, groups: prev.groups.map(g => (g.id === volumeGroup.id ? { ...g, volume: value } : g)) });
          else setVolume(value);
        }}
        onPointerUp={event => { draggingVolume.current = false; setVolumeTo(Number((event.target as HTMLInputElement).value)); }}
        onKeyUp={event => setVolumeTo(Number((event.target as HTMLInputElement).value))}
        // A 56 px tall touch area with the 12 px track drawn across its middle.
        style={{ background: `linear-gradient(to right, hsl(var(--primary)) ${volumeNow}%, hsl(var(--muted)) ${volumeNow}%) center / 100% 12px no-repeat` }}
        className="h-14 flex-1 cursor-pointer appearance-none bg-transparent [&::-moz-range-thumb]:h-9 [&::-moz-range-thumb]:w-9 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-4 [&::-moz-range-thumb]:border-card [&::-moz-range-thumb]:bg-primary [&::-webkit-slider-thumb]:h-9 [&::-webkit-slider-thumb]:w-9 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border-4 [&::-webkit-slider-thumb]:border-card [&::-webkit-slider-thumb]:bg-primary [&::-webkit-slider-thumb]:shadow-md"
      />
      <button type="button" aria-label="Louder" onClick={() => setVolumeTo(volumeNow + VOLUME_STEP)} className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full border-2 border-border active:bg-muted">
        <Volume2 className="h-7 w-7" />
      </button>
      <span className="w-12 text-right text-xl font-bold tabular-nums text-foreground/75">{volumeNow}</span>
    </div>
  );

  const playIcon = (big: boolean) => playBusy
    ? <Loader2 className={`${big ? "h-11 w-11" : "h-8 w-8"} animate-spin`} />
    : shown?.isPlaying
      ? <Pause className={big ? "h-11 w-11" : "h-8 w-8"} fill="currentColor" />
      : <Play className={`${big ? "ml-1.5 h-11 w-11" : "ml-1 h-8 w-8"}`} fill="currentColor" />;
  const playDisabled = (outage && !sonosOwn) || noPlaces || busy !== null;
  // The art is as big as the panel allows: a third of a portrait tablet's width, less beside the list.
  // Beside the list the column is narrow and the height is what runs out: the
  // rest of the player takes about 440 px, the art gets what's left.
  const artPx = shortSide ? 72 : sideBySide ? Math.max(88, Math.min(160, tabHeight - 440)) : Math.max(150, Math.min(220, Math.round(tabWidth * 0.27)));

  return (
    <div
      ref={tabRef}
      className={sideBySide
        ? "grid h-full min-h-0 grid-cols-[clamp(22rem,38%,32rem)_minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] gap-3"
        : wideShort ? "grid h-full min-h-0 grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] grid-rows-[auto_minmax(0,1fr)] gap-3"
        : "flex h-full min-h-0 flex-col gap-3"}
    >
      {outage ? (
        <p className={`shrink-0 rounded-2xl bg-amber-100 px-5 py-3 text-xl font-semibold text-amber-900 dark:bg-amber-500/20 dark:text-amber-200 ${searchSpot}`}>
          {offline ? "Spotify isn't available right now. Check the tablet's Wi-Fi." : state.message}
        </p>
      ) : (
        <form
          role="search"
          onSubmit={event => { event.preventDefault(); search.search(); searchInput.current?.blur(); }}
          className={`flex shrink-0 items-center gap-3 rounded-2xl px-4 ring-2 ring-transparent focus-within:ring-primary ${GLASS} ${searchSpot}`}
        >
          <Search className="h-7 w-7 shrink-0 text-foreground/75" />
          <input
            ref={searchInput}
            type="search"
            inputMode="search"
            enterKeyHint="search"
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            maxLength={search.maxLength}
            value={search.query}
            onChange={event => { search.setQuery(event.target.value); if (view !== "home") closeList(); }}
            onFocus={() => setSearchFocused(true)}
            onBlur={() => setSearchFocused(false)}
            placeholder="What do you want to play?"
            aria-label="Search Spotify"
            className="h-16 min-w-0 flex-1 bg-transparent text-2xl font-semibold text-foreground outline-none placeholder:text-foreground/60 [&::-webkit-search-cancel-button]:hidden"
          />
          {search.loading && <Loader2 className="h-7 w-7 shrink-0 animate-spin text-foreground/75" />}
          {search.query && (
            <button type="button" aria-label="Clear search" onClick={() => { search.clear(); searchInput.current?.blur(); }} className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full active:bg-muted">
              <X className="h-7 w-7" />
            </button>
          )}
        </form>
      )}

      {hidePlayer ? null : compact ? (
        <Panel className={`shrink-0 ${wideShort ? "!p-2" : "!p-3"} ${playerSpot}`}>
          <div className="flex items-center gap-3">
            <Art src={shown?.imageUrl} className="h-16 w-16 rounded-2xl" />
            <div className="min-w-0 flex-1">
              <p className="truncate text-xl font-bold text-foreground">{shown ? shown.title : outage ? "Can't see what's playing" : "Nothing playing"}</p>
              <p className="truncate text-lg text-foreground/75">{shown?.subtitle ?? ""}</p>
            </div>
            {whereButton(false)}
            <button
              type="button"
              aria-label={shown?.isPlaying ? "Pause" : "Play"}
              onClick={togglePlay}
              disabled={playDisabled}
              className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-md active:scale-95 disabled:opacity-40"
            >
              {playIcon(false)}
            </button>
          </div>
          {/* Short screens (a portrait tablet with a reminder up): back, next and volume stay one tap away. */}
          {!searching && !listOpen && !searchFocused && !wideShort && (
            <div className="mt-3 flex items-center gap-3">
              <button type="button" aria-label="Previous song" onClick={() => void quick("previous")} disabled={outage || !spotifyNow || !!sonosOwn}
                className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full border-2 border-border bg-background active:bg-muted disabled:opacity-35">
                <SkipBack className="h-7 w-7" />
              </button>
              <button type="button" aria-label="Next song" onClick={skip} disabled={(outage && !sonosOwn) || !shown || !canSkip}
                className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full border-2 border-border bg-background active:bg-muted disabled:opacity-35">
                <SkipForward className="h-7 w-7" />
              </button>
              <div className="min-w-0 flex-1">{volumeRow}</div>
            </div>
          )}
        </Panel>
      ) : (
        <Panel className={`flex shrink-0 flex-col ${shortSide ? "gap-3 !p-4" : "gap-4"} ${playerSpot}`}>
          <div className={`flex items-center ${shortSide ? "gap-4" : "gap-5"}`}>
            <Art src={shown?.imageUrl} Icon={Music} px={artPx} className={shortSide ? "rounded-2xl shadow-md" : "rounded-3xl shadow-lg"} />
            <div className="min-w-0 flex-1 self-stretch">
              <div className="flex h-full flex-col justify-center gap-1">
                <p className={`font-serif font-bold leading-tight text-foreground ${shortSide ? "line-clamp-1 text-2xl" : "line-clamp-2 text-3xl"}`}>
                  {shown ? shown.title : outage ? "Can't see what's playing" : "Nothing playing"}
                </p>
                <p className="truncate text-xl font-semibold text-foreground/75">
                  {shown ? shown.subtitle : outage ? "Try again in a moment." : noPlaces ? "Open Spotify on a speaker or phone first." : "Search, or tap a playlist below."}
                </p>
                {!sideBySide && <div className="mt-3">{whereButton(true)}</div>}
              </div>
            </div>
          </div>
          {sideBySide && whereButton(true)}

          {spotifyNow?.durationMs && progress !== null && (!shortSide || tabHeight >= SIDE_PROGRESS_MIN_H) ? (
            <div>
              <div className="h-2.5 overflow-hidden rounded-full bg-muted">
                <div className="h-full rounded-full bg-primary" style={{ width: `${Math.min(100, (progress / spotifyNow.durationMs) * 100)}%` }} />
              </div>
              <div className="mt-1 flex justify-between text-base font-semibold tabular-nums text-foreground/75">
                <span>{clockOf(progress)}</span><span>{clockOf(spotifyNow.durationMs)}</span>
              </div>
            </div>
          ) : null}

          <div className={`flex items-center justify-center ${shortSide ? "gap-6" : "gap-8"}`}>
            <RoundButton small={shortSide} label="Previous song" onClick={() => void quick("previous")} disabled={outage || !spotifyNow || !!sonosOwn}>
              <SkipBack className="h-8 w-8" />
            </RoundButton>
            <RoundButton big small={shortSide} label={shown?.isPlaying ? "Pause" : "Play"} onClick={togglePlay} disabled={playDisabled}>
              {playIcon(!shortSide)}
            </RoundButton>
            <RoundButton small={shortSide} label="Next song" onClick={skip} disabled={(outage && !sonosOwn) || !shown || !canSkip}>
              <SkipForward className="h-8 w-8" />
            </RoundButton>
          </div>

          {volumeRow}
        </Panel>
      )}

      <div className={`flex min-h-0 flex-col gap-3 ${sideBySide ? "col-start-2 row-start-2" : wideShort ? "col-span-2 row-start-2" : "flex-1"}`}>
        {statusBanner}
        {fixRoom && <KioskSonosFix room={fixRoom} onClose={() => setFixRoom(null)} />}
        {area}
      </div>
    </div>
  );
}
