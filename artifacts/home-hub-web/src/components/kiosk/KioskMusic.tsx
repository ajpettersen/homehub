import { FitBlock, FitText } from "./KioskFitText";
import { noteMusicPlaying } from "@/lib/kioskMusicState";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { DEVICE_NAME, WEB_PLAYBACK_MESSAGES, type WebPlayback } from "@/components/music/useWebPlayback";
import { KioskSonosFix } from "@/components/kiosk/KioskSonosFix";
import { lastRoomsFor, whatsPlaying } from "@/components/kiosk/musicNow";
import { MUSIC_POLL_TIMEOUT_MS, musicPollQuery, noteMusicCommand, useMusicPoll } from "@/components/kiosk/musicPolling";
import { heldGroups, heldSpotify, holdPlayback } from "@/components/kiosk/musicHold";
import { SonosRooms, useSonosRooms, type PlayModes, type SonosFavorite, type SonosGroup, type SonosRoom } from "@/components/kiosk/KioskSonosRooms";
import { hiddenExplicitNote, resultKindLabel, useMusicSearch, type MusicSearchResult } from "@/components/music/useMusicSearch";
import {
  AlertCircle, Cast, Check, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, Disc3, House, Info, Laptop, Library, ListMusic, Loader2, Mic2,
  Music, Pause, Play, Repeat, Repeat1, Search, Shuffle, SkipBack, SkipForward, Smartphone, Speaker, SlidersHorizontal, Tv, Volume1, Volume2, Waves, X, type LucideIcon,
} from "lucide-react";

/** Play and Pause carry this screen's copy of where Play goes back to (./musicNow.ts lastRoomsFor). */
function withLastRooms(action: string, body: object): object {
  if (action !== "play" && action !== "pause") return body;
  const rooms = lastRoomsFor(undefined);
  return rooms.length ? { ...body, lastRoomIds: rooms } : body;
}

// The wall screen's Music tab, laid out like Spotify's tablet app: a column
// on the left with Home, Search and Your Library; the main area shows shelves
// of covers, search results or the library; a now-playing bar runs along the
// bottom (cover, title, back / play / next, volume, and where it's playing),
// and tapping it opens the full now-playing view. It talks only to
// /api/kiosk/music* and /api/kiosk/sonos*; the server holds the logins.
// Anything going wrong stays inside this tab, as one short line in the bar.
//
// Nothing on the wall screen scrolls: every list shows the page that fits,
// with Previous / Next arrows. Sizes are ordinary (48 px and up to tap).
//
// The gym screen draws this same tab for its one room (`source`, below): the
// server decides where everything plays, so there's no list of places, no
// Sonos rooms and nothing remembered about places. The preview of the gym
// screen in the signed-in app draws it with a sample and every control off.

export interface MusicSpeaker { id: string; name: string; type: string; isActive: boolean; volumePercent: number | null; supportsVolume: boolean }
export interface MusicNowPlaying {
  isPlaying: boolean; title: string; subtitle: string; imageUrl: string | null;
  durationMs: number | null; progressMs: number | null; speaker: MusicSpeaker | null; canSkip: boolean;
  playModes?: PlayModes;
}
/** `people`: first names a parent tagged the playlist with in Settings ("Holden's"). */
export interface MusicPlaylist { id: string; name: string; imageUrl: string | null; trackCount: number | null; people?: string[] }
export interface MusicState {
  problem: string | null;
  message: string | null;
  /** Spotify asked HomeHub to slow down: this may be a few minutes old. Nothing is broken. */
  limited?: boolean;
  nowPlaying: MusicNowPlaying | null;
  speakers: MusicSpeaker[];
  playlists: MusicPlaylist[];
  /** Where music goes when nothing plays and this screen hasn't picked a place (Settings → Voice). */
  defaultPlace?: string | null;
  /** A screen with one fixed place (the gym's, GET /api/kiosk/gym/music): its Sonos rooms, by name. */
  place?: { name: string } | null;
}

/**
 * Where the tab reads music from and sends commands to: GET `base`, POST `base/<action>`, GET
 * `base/search`. The kitchen's by default. `fixed`: one place the server picks (the gym screen's own
 * room), so nothing here chooses, lists or remembers places. `sample`: the preview in the signed-in
 * app, a made-up state with every control off and `note` in the bar; nothing is asked or sent.
 */
export interface MusicSource {
  base: string;
  fixed?: boolean;
  sample?: { state: MusicState; note: string };
}
const KITCHEN_MUSIC: MusicSource = { base: "/api/kiosk/music" };

const NO_SPEAKERS = "No speakers are on. Open Spotify on a speaker or phone first.";
/** Problems that mean there's nothing to control at all; the tab just explains. */
const BLOCKING = new Set(["not_set_up", "not_connected", "reconnect"]);
/** The same, for a screen with one fixed place: no place picked for it yet in Settings. */
const BLOCKING_FIXED = new Set([...BLOCKING, "no_place"]);
/** The wall screen's frosted panels over the background photo (same as pages/Kiosk.tsx). */
const GLASS = "border border-white/40 bg-white/72 shadow-[0_8px_32px_-12px_rgb(0_0_0/0.35)] backdrop-blur-2xl dark:border-white/10 dark:bg-neutral-950/55";
/** A round 48 px button with just an icon. */
const ICON_BUTTON = "flex h-12 w-12 shrink-0 items-center justify-center rounded-full text-foreground active:bg-foreground/10 disabled:opacity-30";
/** A 48 px pill button (Rooms, Fix, Play on…). */
const PILL = "flex h-12 min-w-0 shrink-0 items-center gap-2 rounded-full px-4 text-base font-semibold active:scale-95 disabled:opacity-50";
const GAP_PX = 8;
/** A list row (songs, places, the library): 64 px tall. */
const ROW_PX = 64;
/** Covers on a shelf: picture size range (px); the card adds its padding and two lines of text. */
const COVER_MIN_PX = 104;
const COVER_MAX_PX = 168;
const COVER_EXTRA_PX = 16 + 8 + 24 + 20;
/** A shelf's title row (px), and the gap between shelves. */
const SHELF_HEAD_PX = 48;
/** The smallest cover a shelf shrinks to on a short screen. */
const COVER_TINY_PX = 56;
/** Covers spread out to fill a shelf's width, at most this far apart. */
const SHELF_GAP_MAX_PX = 40;
/** The Previous / "2 / 5" / Next arrows' width. */
const PAGER_PX = 48 + 48 + 48;
/** The now-playing bar's height (px), and its problem line's. */
const BAR_PX = 72;
const NOTICE_PX = 56;
/** The left column's three 48 px rows need this much height; less, they sit side by side as icons. */
const SIDE_NAV_MIN_H = 3 * 48 + 2 * 4 + 16;
/**
 * A tab narrower than SIDE_NAV_MIN_W and shorter than this (an 8" tablet in landscape, 853×533) gets a slim column of
 * icons for Home / Search / Library beside the main area: a row across the top (76 px) would leave the main area too
 * short for a row of covers or results once the bar's status line is showing.
 */
const SLIM_NAV_MAX_H = 440;
/** The main area's padding, top and bottom. */
const MAIN_PAD_PX = 2 * 12;
/** The person chips' row, and the tagging hint's two lines of small type. */
const CHIP_ROW_PX = 48;
const TAG_HINT_PX = 2 * 20;
/**
 * Search covers' smallest row: 72 px pictures with their two lines, the cards' empty 8 px bottom padding given up
 * (CoverGrid's `trim`: the kitchen's tablet with the keyboard up). A shorter area lists the results as rows rather
 * than cut a name.
 */
const COVER_ROW_LEAST_PX = 72 + COVER_EXTRA_PX - 8;
/** A landscape tab shorter than this gets the compact now-playing view (controls, volume and place on one row). */
const NOW_COMPACT_MAX_H = 440;
/** The compact view's one row: shuffle, back, play, next, repeat (264), the volume's least (128), the place (~170), gaps. */
const NOW_COMPACT_ROW_PX = 590;
/** Between columns of rows that end in their own button (a playlist's Shuffle), so it reads as its row's, not the next one's. */
const TRAILING_COL_GAP_PX = 24;
/** At least this wide: the Home / Search / Library column sits on the left; narrower, a row across the top. */
const SIDE_NAV_MIN_W = 900;
/** Shorter than this (the tablet's keyboard up): the now-playing bar steps aside while the search box has focus. */
const BAR_HIDES_FOCUSED_MAX_H = 380;
/** A tab shorter than this (the keyboard up) leaves the explicit-songs note out of search, so a row of results fits. */
const SHORT_TAB_MAX_H = 320;
/**
 * The search area (its padding included) needs this much height for the "Top result" card: the search box, the
 * kinds and the explicit-songs note (76), the card's heading (40) and a card whose title wraps to five lines and
 * whose artists (after a "Clean" mark) wrap to four (170), with the gaps. Less, the Top result is the first row, so
 * the card is never cut off at the bottom with nothing beside it.
 */
const TOP_CARD_MIN_H = 24 + 48 + 76 + 2 * GAP_PX + 40 + 170;
/** Narrower than this, the bar's problem line says just "Fix" (the room is in the message). */
const NARROW_BAR_MAX_W = 1000;
/** The bar shows a volume slider when it's at least this wide. */
const BAR_VOLUME_MIN_W = 820;
/** Shuffle and repeat join the bar from this wide: narrower, they'd squeeze the volume and cut the place's name ("Sport C…"). */
const BAR_MODES_MIN_W = 1000;
/** A screen with one fixed place (the gym) has room for them from here, a small tablet upright (601 px, no volume slider) included. */
const BAR_MODES_FIXED_MIN_W = 560;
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
/** The library's filter for Sonos Favorites (people are filtered by first name). */
/** The server's name for a playlist a parent marked as the whole family's. */
const FAMILY_PERSON = "Family";
const SONOS_FILTER = "\u0000sonos";
/** "Emily's", "Holden & Daphne's", "Family", "Emily's · Family". */
function whose(people: string[]): string {
  const named = people.filter(name => name !== FAMILY_PERSON);
  return [named.length ? `${named.join(" & ")}'s` : "", people.includes(FAMILY_PERSON) ? FAMILY_PERSON : ""].filter(Boolean).join(" · ");
}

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

/** Spotify's progress, moved along locally between checks so the bar doesn't jump every few seconds. */
/** A Sonos group's position, ticking while it plays (the same as useProgress, from plain values). */
function useGroupProgress(key: string | null, progressMs: number | null, durationMs: number | null, playing: boolean): number | null {
  const base = useRef({ at: Date.now(), progress: progressMs });
  const [, tick] = useState(0);
  useEffect(() => { base.current = { at: Date.now(), progress: progressMs }; }, [key, progressMs]);
  useEffect(() => {
    if (!playing || progressMs === null) return;
    const timer = window.setInterval(() => tick(n => n + 1), 1000);
    return () => window.clearInterval(timer);
  }, [playing, progressMs]);
  if (base.current.progress === null || progressMs === null) return null;
  const moved = playing ? Date.now() - base.current.at : 0;
  return Math.min(base.current.progress + moved, durationMs ?? Infinity);
}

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

function Panel({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return <section className={`rounded-2xl p-4 ${GLASS} ${className}`}>{children}</section>;
}

function Art({ src, round, Icon = Music, className = "", px }: { src: string | null | undefined; round?: boolean; Icon?: LucideIcon; className?: string; px?: number }) {
  return (
    <span style={px ? { width: px, height: px } : undefined} className={`flex shrink-0 items-center justify-center overflow-hidden bg-muted ${round ? "rounded-full" : "rounded-md"} ${className}`}>
      {src
        ? <img src={src} alt="" className="h-full w-full object-cover" referrerPolicy="no-referrer" loading="lazy" />
        : <Icon className="h-2/5 w-2/5 text-foreground/60" />}
    </span>
  );
}

/** An element's size, kept up to date as the screen resizes or the keyboard opens. */
function useBoxSize<T extends HTMLElement>() {
  const [element, setElement] = useState<T | null>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    if (!element) return;
    const measure = () => setSize(current => (current.width === element.clientWidth && current.height === element.clientHeight
      ? current : { width: element.clientWidth, height: element.clientHeight }));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [element]);
  return { ref: setElement, ...size };
}

/** A page of a list, back to the first page whenever `resetKey` changes. */
function usePaging<T>(items: T[], perPage: number, resetKey: string) {
  const [page, setPage] = useState(0);
  useEffect(() => { setPage(0); }, [resetKey]);
  const pages = perPage > 0 ? Math.max(1, Math.ceil(items.length / perPage)) : 1;
  const current = Math.min(page, pages - 1);
  return { page: current, pages, setPage, shown: perPage > 0 ? items.slice(current * perPage, current * perPage + perPage) : [] };
}

/** How many columns and rows of a fixed-height item fit in a box. */
function gridFit(width: number, height: number, rowPx: number, minColPx: number, maxCols: number, colGapPx = GAP_PX) {
  const cols = Math.max(1, Math.min(maxCols, Math.floor((width + colGapPx) / (minColPx + colGapPx))));
  const rows = Math.max(0, Math.floor((height + GAP_PX) / (rowPx + GAP_PX)));
  return { cols, rows };
}

/** Previous / Next arrows with "2 / 5" between; nothing when it all fits. */
function Pager({ page, pages, onPage }: { page: number; pages: number; onPage: (page: number) => void }) {
  if (pages <= 1) return null;
  return (
    <div className="flex shrink-0 items-center">
      <button type="button" aria-label="Previous page" disabled={page === 0} onClick={() => onPage(page - 1)} className={ICON_BUTTON}>
        <ChevronLeft className="h-6 w-6" />
      </button>
      <span className="min-w-12 text-center text-sm font-semibold tabular-nums text-foreground/70">{page + 1} / {pages}</span>
      <button type="button" aria-label="Next page" disabled={page >= pages - 1} onClick={() => onPage(page + 1)} className={ICON_BUTTON}>
        <ChevronRight className="h-6 w-6" />
      </button>
    </div>
  );
}

/** A section's title row: the title, then whatever goes on the right (chips, arrows, Close). */
function Heading({ children, right }: { children: React.ReactNode; right?: React.ReactNode }) {
  return (
    <div className="flex min-h-12 shrink-0 items-center gap-2">
      <h2 className="min-w-0 flex-1"><FitText className="text-xl font-semibold text-foreground" min={0.75}>{children}</FitText></h2>
      {right}
    </div>
  );
}

/** A 64 px list row: a picture or icon, a name, a line under it. Songs, places, the library. */
function Row({ label, onClick, disabled, selected, busy, image, round, Icon, title, detail, badge, trailing }: {
  label: string; onClick: () => void; disabled?: boolean; selected?: boolean; busy?: boolean;
  image?: string | null; round?: boolean; Icon: LucideIcon; title: string; detail?: string; badge?: string;
  /** A second button at the row's end (a playlist's Shuffle), beside the row's own. */
  trailing?: React.ReactNode;
}) {
  if (trailing) {
    return (
      <div className="flex w-full items-center gap-1" style={{ height: ROW_PX }}>
        <div className="min-w-0 flex-1"><Row {...{ label, onClick, disabled, selected, busy, image, round, Icon, title, detail, badge }} /></div>
        {trailing}
      </div>
    );
  }
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      style={{ height: ROW_PX }}
      className={`flex w-full items-center gap-3 rounded-xl px-2 text-left active:bg-foreground/10 disabled:opacity-60 ${selected ? "bg-primary/15" : ""}`}
    >
      {image !== undefined
        ? <Art src={image} round={round} Icon={Icon} className="h-12 w-12" />
        : <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-md bg-foreground/10"><Icon className="h-6 w-6 text-foreground/75" /></span>}
      <span className="min-w-0 flex-1">
        <FitText className={`text-base font-semibold leading-snug ${selected ? "text-primary" : "text-foreground"}`} min={0.75} oneLine>{title}</FitText>
        {detail && (
          <span className="flex items-center gap-1.5 text-sm text-foreground/70">
            {badge && <span className="shrink-0 rounded-sm bg-foreground/20 px-1 text-xs font-semibold text-foreground" aria-label="Explicit">{badge}</span>}
            <FitText className="min-w-0" min={0.8} oneLine>{detail}</FitText>
          </span>
        )}
      </span>
      {busy ? <Loader2 className="h-5 w-5 shrink-0 animate-spin text-primary" /> : selected ? <Check className="h-5 w-5 shrink-0 text-primary" /> : null}
    </button>
  );
}

/** A cover card: the picture with the name and a line under it, like Spotify's shelves. */
function Cover({ px, label, onClick, disabled, busy, image, round, Icon, title, detail, trim = 0 }: {
  px: number; label: string; onClick: () => void; disabled?: boolean; busy?: boolean;
  image: string | null; round?: boolean; Icon: LucideIcon; title: string; detail?: string;
  /** Pixels off the card's 8 px bottom padding (CoverGrid, in an area a little short for it). */
  trim?: number;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      style={{ width: px + 16, ...(trim > 0 ? { paddingBottom: 8 - trim } : {}) }}
      className="flex shrink-0 flex-col gap-2 rounded-xl p-2 text-left active:bg-foreground/10 disabled:opacity-60"
    >
      <span className="relative">
        <Art src={image} round={round} Icon={Icon} px={px} className="shadow-md" />
        {busy && (
          <span className={`absolute inset-0 flex items-center justify-center bg-background/60 ${round ? "rounded-full" : "rounded-md"}`}>
            <Loader2 className="h-8 w-8 animate-spin text-primary" />
          </span>
        )}
      </span>
      <span className="min-w-0">
        <FitText className="text-base font-semibold leading-6 text-foreground" min={0.75} oneLine>{title}</FitText>
        <FitText className="h-5 text-sm leading-5 text-foreground/70" min={0.8} oneLine>{detail ?? ""}</FitText>
      </span>
    </button>
  );
}

/** Nothing to show (no playlists yet): a calm line in the middle, and Search. */
function EmptyMusic({ text, onSearch }: { text: string; onSearch?: () => void }) {
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col items-center justify-center gap-3 text-center">
      <ListMusic className="h-10 w-10 text-foreground/60" />
      <p className="text-base text-foreground/75">{text}</p>
      {onSearch && (
        <button type="button" onClick={onSearch} className={`${PILL} bg-primary text-primary-foreground`}>
          <Search className="h-5 w-5" /> Search Spotify
        </button>
      )}
    </div>
  );
}

/** One shelf: a title with "Show all" and arrows, and one row of covers that fits the width. */
interface ShelfSpec<T> { key: string; title: string; items: T[]; keyOf: (item: T) => string; cover: (item: T, px: number) => React.ReactNode; onShowAll?: () => void }
function Shelf<T>({ shelf, width, px: fitPx, compact }: { shelf: ShelfSpec<T>; width: number; px: number; compact?: boolean }) {
  // Compact (a short screen): no title row, the arrows sit beside the covers.
  const across = compact ? width - PAGER_PX - GAP_PX : width;
  let px = fitPx;
  let cols = Math.max(1, Math.floor((across + GAP_PX) / (px + 16 + GAP_PX)));
  // More than half a cover spare: one more cover, each a little smaller (never under the usual minimum).
  const smaller = Math.floor((across - GAP_PX * cols) / (cols + 1)) - 16;
  if (across - cols * (px + 16 + GAP_PX) > (px + 16) / 2 && smaller >= Math.min(COVER_MIN_PX, fitPx)) { cols += 1; px = smaller; }
  // The spare width goes between the covers (up to a point), so a row doesn't end in a ragged gap.
  const gap = cols > 1 ? Math.min(SHELF_GAP_MAX_PX, Math.max(GAP_PX, Math.floor((across - cols * (px + 16)) / (cols - 1)))) : GAP_PX;
  const { page, pages, setPage, shown } = usePaging(shelf.items, cols, `${shelf.key}|${cols}`);
  const covers = (
    <ul className="flex min-w-0 overflow-hidden" style={{ gap }}>
      {shown.map(item => <li key={shelf.keyOf(item)} className="shrink-0">{shelf.cover(item, px)}</li>)}
    </ul>
  );
  if (compact) {
    return (
      <section aria-label={shelf.title} className="flex shrink-0 items-center justify-between" style={{ gap: GAP_PX }}>
        {covers}
        <Pager page={page} pages={pages} onPage={setPage} />
      </section>
    );
  }
  return (
    <section aria-label={shelf.title} className="flex shrink-0 flex-col">
      <Heading right={(
        <>
          {shelf.onShowAll && shelf.items.length > cols && (
            <button type="button" onClick={shelf.onShowAll} className="h-12 shrink-0 rounded-full px-3 text-sm font-semibold text-foreground/70 active:bg-foreground/10">
              Show all
            </button>
          )}
          <Pager page={page} pages={pages} onPage={setPage} />
        </>
      )}>
        {shelf.title}
      </Heading>
      {covers}
    </section>
  );
}

/** How one shelf fits a height, as Shelves picks: 3 titled with 104 px covers or more, 2 titled smaller, 1 no title row, 0 none. */
function shelfFit(height: number): number {
  const covers = height - SHELF_HEAD_PX - COVER_EXTRA_PX;
  return covers >= COVER_MIN_PX ? 3 : covers >= COVER_TINY_PX ? 2 : height - COVER_EXTRA_PX >= COVER_TINY_PX ? 1 : 0;
}

/**
 * Home: as many shelves as fit with covers at least 104 px (bigger when
 * there's room), in the order given. The rest are in Your Library.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function Shelves({ shelves, empty }: { shelves: ShelfSpec<any>[]; empty: React.ReactNode }) {
  const box = useBoxSize<HTMLDivElement>();
  let count = 0;
  let px = COVER_MIN_PX;
  for (let n = shelves.length; n >= 1; n -= 1) {
    const each = Math.floor((box.height - GAP_PX * (n - 1)) / n) - SHELF_HEAD_PX - COVER_EXTRA_PX;
    if (each >= COVER_MIN_PX) { count = n; px = Math.min(COVER_MAX_PX, each); break; }
  }
  // Too short even for one shelf of 104 px covers: one shelf, as big as fits,
  // and on a very short screen (the keyboard up) without its title row.
  let compact = false;
  if (count === 0 && shelves.length > 0) {
    const each = box.height - SHELF_HEAD_PX - COVER_EXTRA_PX;
    if (each >= COVER_TINY_PX) { count = 1; px = each; }
    else if (box.height - COVER_EXTRA_PX >= COVER_TINY_PX) { count = 1; px = Math.min(COVER_MIN_PX, box.height - COVER_EXTRA_PX); compact = true; }
  }
  return (
    <div ref={box.ref} className="flex min-h-0 flex-1 flex-col overflow-hidden" style={{ gap: GAP_PX }}>
      {shelves.length === 0 ? empty : shelves.slice(0, count).map(shelf => <Shelf key={shelf.key} shelf={shelf} width={box.width} px={px} compact={compact} />)}
    </div>
  );
}

/**
 * A paged grid of 64 px rows filling the space it has: as many columns as fit
 * (at least `minColPx` wide each), as many rows as fit.
 */
function RowGrid<T>({ items, keyOf, render, minColPx = 300, maxCols = 3, colGapPx = GAP_PX, resetKey, empty, head }: {
  items: T[]; keyOf: (item: T) => string; render: (item: T) => React.ReactNode;
  minColPx?: number; maxCols?: number; resetKey: string; empty?: React.ReactNode;
  /** Space between columns (rows ending in their own button want more). */
  colGapPx?: number;
  /** What goes above the grid, given the Previous / Next arrows to put in it. */
  head?: (arrows: React.ReactNode) => React.ReactNode;
}) {
  const box = useBoxSize<HTMLDivElement>();
  const { cols, rows } = gridFit(box.width, box.height, ROW_PX, minColPx, maxCols, colGapPx);
  const { page, pages, setPage, shown } = usePaging(items, cols * rows, `${resetKey}|${cols}x${rows}`);
  const arrows = <Pager page={page} pages={pages} onPage={setPage} />;
  return (
    <>
      {head ? head(arrows) : null}
      <div ref={box.ref} className="min-h-0 flex-1 overflow-hidden">
        {items.length === 0 ? empty : (
          <ul className="grid" style={{ rowGap: GAP_PX, columnGap: colGapPx, gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gridAutoRows: ROW_PX }}>
            {shown.map(item => <li key={keyOf(item)} className="min-w-0">{render(item)}</li>)}
          </ul>
        )}
      </div>
      {!head && pages > 1 && <div className="flex shrink-0 justify-end">{arrows}</div>}
    </>
  );
}

/** A paged grid of covers filling the space it has (search results: artists, albums, playlists). */
function CoverGrid<T>({ items, keyOf, cover, resetKey, head }: {
  items: T[]; keyOf: (item: T) => string; cover: (item: T, px: number, trim: number) => React.ReactNode; resetKey: string;
  head: (arrows: React.ReactNode) => React.ReactNode;
}) {
  const box = useBoxSize<HTMLDivElement>();
  // Two rows of covers if they'd be at least 104 px, else one row as big as fits (at most 168 px).
  const twoRows = Math.floor((box.height - GAP_PX) / 2) - COVER_EXTRA_PX;
  const rows = twoRows >= COVER_MIN_PX ? 2 : 1;
  const px = Math.max(72, Math.min(COVER_MAX_PX, rows === 2 ? twoRows : box.height - COVER_EXTRA_PX));
  // One row of the smallest covers a little taller than the area (COVER_ROW_LEAST_PX): the cards' empty bottom
  // padding gives way, so nothing goes under the edge and nothing that shows moves.
  const trim = rows === 1 && box.height > 0 ? Math.min(8, Math.max(0, px + COVER_EXTRA_PX - box.height)) : 0;
  const cols = Math.max(1, Math.floor((box.width + GAP_PX) / (px + 16 + GAP_PX)));
  const { page, pages, setPage, shown } = usePaging(items, cols * rows, `${resetKey}|${cols}x${rows}`);
  return (
    <>
      {head(<Pager page={page} pages={pages} onPage={setPage} />)}
      <div ref={box.ref} className="min-h-0 flex-1 overflow-hidden">
        <ul className="flex flex-wrap content-start" style={{ gap: GAP_PX }}>
          {shown.map(item => <li key={keyOf(item)} className="shrink-0">{cover(item, px, trim)}</li>)}
        </ul>
      </div>
    </>
  );
}

/**
 * Filter chips on one row ("Everyone", "Holden's", "Daphne's"…), 48 px tall.
 * Chips that don't fit go behind a "More" chip that shows the next few (and
 * then the first ones again), so a chip is never squeezed down to "H…".
 */
const CHIP = "h-12 shrink-0 whitespace-nowrap rounded-full px-4 text-base font-semibold";
function FilterChips({ options, value, onPick, label }: {
  options: Array<{ value: string | null; label: string }>; value: string | null; onPick: (value: string | null) => void; label: string;
}) {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const measureRef = useRef<HTMLDivElement | null>(null);
  const [room, setRoom] = useState<{ across: number; widths: number[] }>({ across: 0, widths: [] });
  const [start, setStart] = useState(1);
  const key = options.map(option => option.label).join("|");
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
  // The ruler holds More, then every option; the first option ("Everyone") always shows.
  const [moreW = 0, ...optionW] = room.widths;
  const from = start < options.length ? start : 1;
  let used = optionW[0] ?? 0;
  let end = from;
  while (end < options.length) {
    const next = used + GAP_PX + (optionW[end] ?? 0);
    const needsMore = end + 1 < options.length || from > 1;
    if (next + (needsMore ? GAP_PX + moreW : 0) > room.across) break;
    used = next;
    end += 1;
  }
  if (end === from && from < options.length) end = from + 1;
  const paged = end < options.length || from > 1;
  const chip = (option: { value: string | null; label: string }) => (
    <button key={option.label} type="button" onClick={() => onPick(option.value)} aria-pressed={value === option.value}
      className={`${CHIP} ${value === option.value ? "bg-primary text-primary-foreground" : "bg-foreground/10 text-foreground active:bg-foreground/20"}`}>
      {option.label}
    </button>
  );
  return (
    <div ref={boxRef} className="relative flex min-w-0 shrink-0 overflow-hidden" style={{ gap: GAP_PX }} role="group" aria-label={label}>
      <div ref={measureRef} aria-hidden className="invisible absolute left-0 top-0 flex" style={{ gap: GAP_PX }}>
        <span className={CHIP}>More</span>
        {options.map(option => <span key={option.label} className={CHIP}>{option.label}</span>)}
      </div>
      {options.length > 0 && chip(options[0])}
      {options.slice(from, end).map(chip)}
      {paged && (
        <button type="button" onClick={() => setStart(end < options.length ? end : 1)} aria-label={`More: ${label}`}
          className={`${CHIP} border border-foreground/25 text-foreground active:bg-foreground/10`}>
          More
        </button>
      )}
    </div>
  );
}

/** The volume: a slider with a 48 px touch area, and in the full view quieter / louder buttons beside it. */
function VolumeSlider({ value, label, buttons, onDrag, onSet, draggingRef, className = "", disabled = false }: {
  value: number; label: string; buttons?: boolean; className?: string;
  onDrag: (value: number) => void; onSet: (value: number) => void; draggingRef: React.MutableRefObject<boolean>;
  disabled?: boolean;
}) {
  return (
    <div className={`flex min-w-0 items-center gap-1 ${disabled ? "opacity-50" : ""} ${className}`}>
      <button type="button" aria-label="Quieter" onClick={() => onSet(value - VOLUME_STEP)} disabled={disabled} className={ICON_BUTTON}>
        <Volume1 className="h-6 w-6" />
      </button>
      <input
        type="range"
        min={0}
        max={100}
        step={1}
        value={value}
        aria-label={label}
        disabled={disabled}
        onPointerDown={() => { draggingRef.current = true; }}
        onChange={event => onDrag(Number(event.target.value))}
        onPointerUp={event => { draggingRef.current = false; onSet(Number((event.target as HTMLInputElement).value)); }}
        onKeyUp={event => onSet(Number((event.target as HTMLInputElement).value))}
        // A 48 px tall touch area with a 6 px track drawn across its middle.
        style={{ background: `linear-gradient(to right, hsl(var(--primary)) ${value}%, hsl(var(--foreground) / 0.2) ${value}%) center / 100% 6px no-repeat` }}
        className="h-12 min-w-0 flex-1 cursor-pointer appearance-none rounded-full bg-transparent [&::-moz-range-thumb]:h-5 [&::-moz-range-thumb]:w-5 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-foreground [&::-webkit-slider-thumb]:h-5 [&::-webkit-slider-thumb]:w-5 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-foreground [&::-webkit-slider-thumb]:shadow"
      />
      {buttons && (
        <>
          <button type="button" aria-label="Louder" onClick={() => onSet(value + VOLUME_STEP)} disabled={disabled} className={ICON_BUTTON}>
            <Volume2 className="h-6 w-6" />
          </button>
          <span className="w-10 text-right text-sm font-semibold tabular-nums text-foreground/70">{value}</span>
        </>
      )}
    </div>
  );
}

type ResultKind = "all" | "tracks" | "artists" | "albums" | "playlists";
const RESULT_KINDS: Array<{ id: ResultKind; label: string }> = [
  { id: "all", label: "All" }, { id: "tracks", label: "Songs" }, { id: "artists", label: "Artists" },
  { id: "albums", label: "Albums" }, { id: "playlists", label: "Playlists" },
];

/** The left column's sections. */
type Section = "home" | "search" | "library";
const SECTIONS: Array<{ id: Section; label: string; Icon: LucideIcon }> = [
  { id: "home", label: "Home", Icon: House }, { id: "search", label: "Search", Icon: Search }, { id: "library", label: "Your Library", Icon: Library },
];
/** Over the main area: the list of places (where music plays), or the Sonos rooms. */
type Picker = "places" | "rooms";
/** What to start, through the one play endpoint (it switches to a shared play-in-rooms later without the screen changing). */
type PlayWhat =
  /** `shuffle`: "shuffle play", the songs in a random order and shuffle left on. */
  | { action: "play"; playlistId?: string; label: string; shuffle?: boolean }
  | { action: "play-item"; type: MusicSearchResult["type"]; id: string; name: string; label: string };
/** The one line in the now-playing bar: connecting to a room, what happened, or what went wrong and how to fix it. */
type Status = {
  /** `info`: a calm note that stays (the gym screen's preview: its controls work only on the screen). */
  kind: "busy" | "ok" | "problem" | "info"; text: string;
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

/**
 * The last answer per source, so the tab drawn again (its own button tapped, or coming
 * back to Music) shows the bar at once instead of a spinner until the next one.
 */
const lastMusicStates = new Map<string, MusicState>();

export function MusicTab({ webPlayback, source = KITCHEN_MUSIC }: { webPlayback?: WebPlayback | null; source?: MusicSource } = {}) {
  const fixed = !!source.fixed;
  const sample = source.sample ?? null;
  const lastMusicState = sample?.state ?? lastMusicStates.get(source.base) ?? null;
  const [state, setState] = useState<MusicState | null>(() => lastMusicState);
  const [offline, setOffline] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  /** The Sonos room whose one-time Spotify set-up steps are open ("Fix Sport Court"). */
  const [fixRoom, setFixRoom] = useState<string | null>(null);
  const [volume, setVolume] = useState<number | null>(() => {
    const speaker = lastMusicState?.nowPlaying?.speaker ?? lastMusicState?.speakers.find(s => s.isActive) ?? null;
    return speaker?.volumePercent ?? null;
  });
  const [section, setSection] = useState<Section>("home");
  const [picker, setPicker] = useState<Picker | null>(null);
  const pickerOpen = useRef(false);
  /** The full now-playing view, opened by tapping the bar. */
  const [nowOpen, setNowOpen] = useState(false);
  // Something chosen with nowhere to play it yet: the place list plays it once a place is picked.
  const [waiting, setWaiting] = useState<{ label: string; play: (place: Place) => Promise<void>; roomsOnly?: boolean } | null>(null);
  const [chosenKey, setChosenKey] = useState<string | null>(() => (fixed ? null : readLastPlace()));
  // Sonos rooms (where the music plays), when the household connected Sonos. A fixed place has none to pick.
  const sonos = useSonosRooms(!fixed);
  const [resultKind, setResultKind] = useState<ResultKind>("all");
  const [playingKey, setPlayingKey] = useState<string | null>(null);
  // The library's filter: a person's first name ("Holden's", tagged by a parent in Settings), Sonos Favorites, or everything.
  const [filter, setFilter] = useState<string | null>(null);
  const [, setFailedTick] = useState(0);
  const lastProblem = useRef<string | null>(null);
  /** Shuffle/repeat as the server says they now are, after a control that worked. */
  const lastModes = useRef<PlayModes | null>(null);
  /** Shown until the next look at Spotify or Sonos catches up (they take a moment to report it). */
  const [modesShown, setModesShown] = useState<{ modes: PlayModes; at: number } | null>(null);
  const draggingVolume = useRef(false);
  const searchInput = useRef<HTMLInputElement>(null);
  const focusSearch = useRef(false);
  const search = useMusicSearch(`${source.base}/search`);
  const [searchFocused, setSearchFocused] = useState(false);
  const tab = useBoxSize<HTMLDivElement>();
  /** The glass area beside the Home / Search / Library column: whether the Top result card fits. */
  const mainArea = useBoxSize<HTMLElement>();
  /** Search's line over the results (explicit songs hidden…): its last height, for whether a row of covers fits under it. */
  const searchNote = useBoxSize<HTMLParagraphElement>();

  // Opening Search puts the cursor in the box, like Spotify.
  useEffect(() => {
    if (section === "search" && !picker && focusSearch.current) { focusSearch.current = false; searchInput.current?.focus(); }
  }, [section, picker]);

  // Just opened, or picking where to play: the list of speakers should be recent.
  const choosing = useRef(true);
  const misses = useRef(0);
  const load = useCallback(async () => {
    // The preview's sample never asks anything.
    if (sample) return;
    try {
      const response = await fetch(`${source.base}${musicPollQuery(choosing.current)}`, { cache: "no-store", signal: AbortSignal.timeout(MUSIC_POLL_TIMEOUT_MS) });
      if (!response.ok) throw new Error(String(response.status));
      const answer = await response.json() as MusicState;
      // A Pause or Play just confirmed stays shown, even if this answer left before it (./musicHold.ts).
      const next = { ...answer, nowPlaying: heldSpotify(answer.nowPlaying) };
      lastMusicStates.set(source.base, next);
      choosing.current = pickerOpen.current;
      misses.current = 0;
      setState(next);
      setOffline(false);
      if (!draggingVolume.current) {
        const speaker = next.nowPlaying?.speaker ?? next.speakers.find(s => s.isActive) ?? null;
        setVolume(speaker?.volumePercent ?? null);
      }
    } catch {
      // One missed answer (HomeHub restarting) isn't an outage while there's something to show.
      misses.current += 1;
      if (misses.current > 1 || !lastMusicStates.has(source.base)) setOffline(true);
    }
  }, [sample, source.base]);

  useMusicPoll(load, !sample, !!state?.nowPlaying?.isPlaying);
  // The list of places opened: look at once.
  useEffect(() => {
    pickerOpen.current = picker === "places";
    if (picker !== "places" || fixed) return;
    choosing.current = true;
    void load();
  }, [picker, fixed, load]);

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
    if (sample) return sample.note;
    setBusy(action);
    try {
      const response = await fetch(`${source.base}/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // A fixed place: the server knows where; this screen sends no rooms of its own.
        body: JSON.stringify(fixed ? body : withLastRooms(action, body)),
      });
      const answer = await response.json().catch(() => null) as { ok?: boolean; error?: string; problem?: string; playModes?: PlayModes } | null;
      lastProblem.current = answer?.problem ?? null;
      lastModes.current = answer?.playModes ?? null;
      return response.ok && answer?.ok === true ? null : answer?.error ?? "Spotify isn't available right now. Try again in a moment.";
    } catch {
      lastProblem.current = "offline";
      return "No connection. Check the tablet's Wi-Fi, then try again.";
    } finally {
      setBusy(null);
      // Spotify takes a moment to reflect a change.
      noteMusicCommand();
    }
  }, [fixed, sample, source.base]);

  const spotifyNow = state?.nowPlaying ?? null;
  const progress = useProgress(spotifyNow);
  // A Sonos group's own track (music started from the Sonos app, or by the wall screen app's relay): its position.
  const clockGroup = (sonos.state?.groups ?? []).find(group => group.playback === "playing" && group.nowPlaying?.progressMs != null)
    ?? (sonos.state?.groups ?? []).find(group => group.playback === "paused" && group.nowPlaying?.progressMs != null) ?? null;
  const groupProgress = useGroupProgress(clockGroup?.id ?? null, clockGroup?.nowPlaying?.progressMs ?? null, clockGroup?.nowPlaying?.durationMs ?? null, clockGroup?.playback === "playing");

  // Whether music is on anywhere in the house, for the anonymous wake numbers in the voice log.
  // A hook, so it stays above the early returns below: one after them crashed the tab on load.
  const anythingPlaying = state === null ? null : (spotifyNow?.isPlaying ?? false) || (sonos.available ? sonos.state?.groups ?? [] : []).some(group => group.playback === "playing");
  useEffect(() => { if (anythingPlaying !== null) noteMusicPlaying(anythingPlaying); }, [anythingPlaying]);

  if (state === null) {
    return offline
      ? <Panel><p className="py-2 text-lg text-foreground/75">Spotify isn't available right now.</p></Panel>
      : <Panel><Loader2 className="h-6 w-6 animate-spin text-foreground/75" /></Panel>;
  }

  if (state.problem && (fixed ? BLOCKING_FIXED : BLOCKING).has(state.problem)) {
    return (
      <Panel className="flex flex-col items-center gap-3 py-10 text-center">
        <Music className="h-10 w-10 text-foreground/75" />
        <p className="max-w-lg text-xl font-semibold text-foreground">{state.message}</p>
      </Panel>
    );
  }

  const speakers = state.speakers;
  const activeSpeaker = spotifyNow?.speaker ?? speakers.find(speaker => speaker.isActive) ?? null;
  // Spotify down: say so, and don't offer controls that can't work. Only asking for a break isn't that: what we
  // last saw stays up and everything can still be tapped.
  const limited = state.limited === true || state.problem === "rate_limited";
  const outage = (state.problem !== null && state.problem !== "rate_limited") || offline;
  const playingHere = !!webPlayback?.deviceId && activeSpeaker?.id === webPlayback.deviceId;
  const searching = search.query.trim().length >= 2;
  const webProblem = webPlayback?.problem ? WEB_PLAYBACK_MESSAGES[webPlayback.problem] : null;

  const rooms = sonos.available ? sonos.state?.rooms ?? [] : [];
  const groups = sonos.available ? sonos.state?.groups ?? [] : [];
  // A fixed place (the gym screen's room): the only place, decided by the server; nothing to list or pick.
  const fixedPlace: Place | null = fixed && state.place
    ? { key: "fixed", name: state.place.name, detail: "", type: "Speaker", roomIds: null, deviceId: null, ready: true }
    : null;
  // Nothing that plays or controls music works in the preview.
  const inert = !!sample;
  const allPlaces = outage ? [] : fixed ? (fixedPlace ? [fixedPlace] : []) : placesFrom(rooms, groups, speakers, !!webPlayback);
  // A place that didn't connect counts again once Spotify lists it.
  const failed = new Set([...failedNow()].filter(key => !allPlaces.find(place => place.key === key)?.ready));
  const places = allPlaces
    .map((place, index) => ({ place, index }))
    .sort((a, b) => placeRank(a.place, failed) - placeRank(b.place, failed) || a.index - b.index)
    .map(({ place }) => place);
  const noPlaces = !outage && !limited && places.length === 0 && !activeSpeaker;

  // ── where the music is now ──
  // Spotify playing on a speaker that's a Sonos room means those Sonos rooms;
  // with Spotify quiet, a Sonos group playing something of its own.
  // What the buttons control and what shows: one rule for this tab, Home's tile and the server (./musicNow.ts).
  const { spotifyGroup, sourceGroup, sonosOwn, shown } = whatsPlaying({ spotifyNow, activeSpeaker, rooms, groups, groupName: group => groupPlace(group, rooms).name, lastRoomIds: lastRoomsFor(sonos.state?.lastRoomIds) });
  const sonosOnlyGroup = !activeSpeaker
    ? groups.find(group => group.playback === "playing") ?? groups.find(group => group.playback === "paused" && group.nowPlaying) ?? null
    : null;
  const liveGroup = sourceGroup ?? spotifyGroup ?? sonosOnlyGroup;
  const currentPlace: Place | null = fixed ? (shown ? fixedPlace : null)
    : playingHere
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
  const target: Place | null = fixed ? (outage ? null : fixedPlace)
    : usable(currentPlace ?? undefined)
    ?? usable(places.find(place => place.key === chosenKey))
    ?? (defaultName ? usable(places.find(place => (place.key === "everywhere" ? defaultName === "everywhere" : placeName(place.name) === defaultName))) : undefined)
    ?? (places.length === 1 ? usable(places[0]) ?? null : null);



  // Volume for where it's playing: the Sonos group's own volume (Spotify often
  // can't set a Sonos speaker's), else the Spotify speaker's.
  const volumeGroup = liveGroup && liveGroup.volume !== null ? liveGroup : null;
  const volumeNow = volumeGroup ? volumeGroup.volume : (!outage && activeSpeaker?.supportsVolume ? volume : null);

  // A fixed place is never remembered (that's the kitchen's last place, on its own screen).
  const remember = (place: Place) => { if (place.key && !fixed) { rememberPlace(place.key); setChosenKey(place.key); } };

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
    if (!alreadyThere && !fixed) {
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
      // A fixed place's rooms Spotify can't reach get the same "Fix <rooms>" steps; there's nowhere else to offer.
      const unreachable = lastProblem.current === "spotify_not_found" && (fixed ? !!state.place : !!place.roomIds);
      if (unreachable && !fixed) {
        failedPlaces.set(place.key, Date.now()); setFailedTick(tick => tick + 1);
        // Back from the list of places: the bar's line offers places that work and "Fix <room>".
        setPicker(null); setWaiting(null);
      }
      setStatus({ kind: "problem", text: problem, retry: alreadyThere || fixed ? undefined : { what, from: place, after }, setup: unreachable ? place.name : undefined });
      return false;
    }
    if (failedPlaces.delete(place.key)) setFailedTick(tick => tick + 1);
    remember(place);
    setStatus({ kind: "ok", text: what.label === MOVED ? `Playing on ${place.name}` : `Playing ${what.label} on ${place.name}` });
    after?.();
    return true;
  };

  /** Done choosing: put the keyboard and the list of places away (search results stay, like Spotify). */
  const finishPlay = () => {
    searchInput.current?.blur();
    setPicker(null);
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
    setPicker("places");
    setNowOpen(false);
    searchInput.current?.blur();
    return false;
  };

  const closeList = () => { setPicker(null); setWaiting(null); };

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

  const playPlaylist = async (playlist: MusicPlaylist, shuffle = false) => {
    setPlayingKey(`${shuffle ? "shuffle" : "playlist"}:${playlist.id}`);
    try {
      await playSomewhere(shuffle
        ? { action: "play", playlistId: playlist.id, label: playlist.name, shuffle: true }
        : { action: "play", playlistId: playlist.id, label: playlist.name });
    } finally { setPlayingKey(null); }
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
    setPicker("places");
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

  /**
   * Pause, play, next or previous for what's really playing. The server picks
   * the Sonos group or Spotify (lib/musicControl.ts). The button spins until
   * the server answers; paused or playing shows only once it says it worked,
   * then stays for a few seconds whatever a late poll says (./musicHold.ts).
   */
  const control = async (action: "pause" | "play" | "next" | "previous") => {
    const playingAfter = action === "pause" ? false : action === "play" ? true : null;
    const roomIds = sourceGroup?.roomIds ?? null;
    const problem = await send(action, action === "play" ? { deviceId: null } : {});
    if (problem) {
      setStatus({ kind: "problem", text: problem });
    } else if (playingAfter !== null) {
      holdPlayback({ playing: playingAfter, roomIds, spotify: !roomIds });
      sonos.setState(prev => prev && { ...prev, groups: heldGroups(prev.groups) });
      setState(current => current && { ...current, nowPlaying: heldSpotify(current.nowPlaying) });
    }
    // A Sonos group may have changed too.
  };

  const togglePlay = () => {
    if (shown?.isPlaying) { void control("pause"); return; }
    // Nothing to pick up: play where it was, on the target (or ask where).
    if (!sourceGroup && !activeSpeaker) { void playSomewhere({ action: "play", label: MOVED }); return; }
    void control("play");
  };

  const skip = () => { void control("next"); };

  /**
   * Shuffle on/off, and repeat off → this song → all → off (one song first: it's what's asked for most), for what's playing. The button changes only
   * once the server says it worked (like play/pause's reason on failure), to the modes it reports.
   */
  const changeModes = async (action: "shuffle" | "repeat") => {
    const current = modes ?? { shuffle: false, repeat: "off" as const };
    const body = action === "shuffle"
      ? { on: !current.shuffle }
      : { mode: current.repeat === "off" ? "one" : current.repeat === "one" ? "all" : "off" };
    const problem = await send(action, body);
    if (problem) { setStatus({ kind: "problem", text: problem }); return; }
    if (lastModes.current) setModesShown({ modes: lastModes.current, at: Date.now() });
  };

  const setVolumeTo = (percent: number) => {
    const clamped = Math.max(0, Math.min(100, Math.round(percent)));
    if (volumeGroup) {
      const { id, volume: before } = volumeGroup;
      const show = (value: number | null) => sonos.setState(prev => prev && { ...prev, groups: prev.groups.map(g => (g.id === id ? { ...g, volume: value } : g)) });
      show(clamped);
      void sonos.send("volume", { roomId: volumeGroup.coordinatorId, percent: clamped }).then(problem => {
        if (!problem) return;
        show(before);
        setStatus({ kind: "problem", text: problem });
      });
      return;
    }
    const before = volume;
    setVolume(clamped);
    void send("volume", { percent: clamped }).then(problem => {
      if (!problem) return;
      setVolume(before);
      setStatus({ kind: "problem", text: problem });
    });
  };

  const openPlaces = () => {
    if (picker && !waiting) { closeList(); return; }
    setWaiting(null);
    setPicker("places");
    setNowOpen(false);
    searchInput.current?.blur();
  };

  const goTo = (next: Section) => {
    closeList();
    setNowOpen(false);
    if (next === "search") focusSearch.current = true;
    else setSearchFocused(false);
    setSection(next);
    if (next === "search" && section === "search" && !picker) searchInput.current?.focus();
  };

  const showLibrary = (value: string | null) => { setFilter(value); goTo("library"); };

  const disabledNow = busy !== null || playingKey !== null || inert;
  // "Family" (a parent's "for the whole family", Settings → Music → Playlists) goes after the people.
  const people = [...new Set(state.playlists.flatMap(item => item.people ?? []))]
    .sort((a, b) => (a === FAMILY_PERSON ? 1 : b === FAMILY_PERSON ? -1 : a.localeCompare(b)));
  const favorites = sonos.available ? sonos.state?.favorites ?? [] : [];

  const playlistCover = (playlist: MusicPlaylist, px: number, showPeople = true) => (
    <Cover
      px={px}
      label={`Play ${playlist.name}`}
      Icon={ListMusic}
      image={playlist.imageUrl}
      title={playlist.name}
      detail={showPeople && playlist.people?.length ? whose(playlist.people) : playlist.trackCount !== null ? `${playlist.trackCount} songs` : "Playlist"}
      busy={playingKey === `playlist:${playlist.id}`}
      disabled={outage || disabledNow}
      onClick={() => void playPlaylist(playlist)}
    />
  );
  const favoriteCover = (favorite: SonosFavorite, px: number) => (
    <Cover
      px={px}
      label={`Play ${favorite.name}, a Sonos Favorite`}
      Icon={favorite.kind === "playlist" ? ListMusic : Speaker}
      image={favorite.imageUrl}
      title={favorite.name}
      detail={favorite.kind === "playlist" ? "Sonos playlist" : "Sonos Favorite"}
      busy={playingKey === `sonos:${favorite.id}`}
      disabled={disabledNow}
      onClick={() => void playFavorite(favorite)}
    />
  );
  const resultLabel = (item: MusicSearchResult) =>
    `Play ${resultKindLabel(item.type).toLowerCase()} ${item.name}${item.type === "track" || item.type === "album" ? ` by ${item.subtitle}` : ""}`;
  const resultCover = (item: MusicSearchResult, px: number, trim: number) => (
    <Cover
      px={px}
      trim={trim}
      label={resultLabel(item)}
      Icon={resultIcon(item.type)}
      image={item.imageUrl}
      round={item.type === "artist"}
      title={item.name}
      detail={item.type === "artist" ? "Artist" : item.subtitle.replace(/^Playlist · /, "")}
      busy={playingKey === `${item.type}:${item.id}`}
      disabled={disabledNow}
      onClick={() => void playResult(item)}
    />
  );
  const resultRow = (item: MusicSearchResult, detail: string) => (
    <Row
      label={resultLabel(item)}
      Icon={resultIcon(item.type)}
      image={item.imageUrl}
      round={item.type === "artist"}
      title={item.name}
      detail={detail}
      badge={item.explicit ? "E" : undefined}
      busy={playingKey === `${item.type}:${item.id}`}
      disabled={disabledNow}
      onClick={() => void playResult(item)}
    />
  );

  // Whose playlists (Home and Your Library share the filter): everyone, a person a parent tagged, or Sonos Favorites.
  const who = filter === SONOS_FILTER ? (favorites.length ? SONOS_FILTER : null) : filter && people.includes(filter) ? filter : null;
  const filterOptions = [
    { value: null, label: "Everyone" },
    ...people.map(name => ({ value: name, label: name === FAMILY_PERSON ? FAMILY_PERSON : `${name}'s` })),
    ...(favorites.length ? [{ value: SONOS_FILTER, label: "Sonos Favorites" }] : []),
  ];
  const filterChips = filterOptions.length > 1 && <FilterChips options={filterOptions} value={who} onPick={setFilter} label="Whose playlists" />;
  const tagHint = people.length === 0 && state.playlists.length > 0 && (
    <p className="text-sm text-foreground/70">
      To sort playlists by person, a parent tags them in the HomeHub app: Settings → Music → Playlists.
    </p>
  );

  const emptyMusic = outage
    ? <EmptyMusic text="Playlists will be back when Spotify is." />
    : limited ? <EmptyMusic text="Playlists will be back in a few minutes." />
    : <EmptyMusic text="No playlists yet. Find something to play with Search." onSearch={() => goTo("search")} />;

  // The one line in the bar: what's happening, what went wrong (and what to do), or Spotify being down.
  // Spotify asking for a break is never an alarm, and says nothing at all while music plays.
  const statusLine: Status | null = (status?.kind === "problem" && lastProblem.current === "rate_limited" ? { ...status, kind: "info", retry: undefined } : status)
    ?? (outage ? { kind: shown?.isPlaying && !offline ? "info" : "problem", text: offline ? "Spotify isn't available right now. Check the tablet's Wi-Fi." : state.message ?? "Spotify isn't available right now." } : null)
    ?? (webProblem ? { kind: "problem", text: webProblem } : null)
    ?? (sample ? { kind: "info", text: sample.note } : null)
    ?? (limited && !shown?.isPlaying ? { kind: "info", text: "Spotify is taking a short break, so this may be a few minutes behind." } : null);
  // The main area's height inside its padding (0 until measured).
  const mainRoom = Math.max(0, mainArea.height - MAIN_PAD_PX);

  // ── the main area: the list of places or rooms over whichever section is open ──
  let main: React.ReactNode;
  if (picker === "rooms" && sonos.available) {
    main = <SonosRooms sonos={sonos} onClose={() => setPicker(outage ? null : "places")} />;
  } else if (picker === "places" && !outage) {
    const options = waiting?.roomsOnly ? places.filter(place => place.roomIds) : places;
    main = (
      <RowGrid
        items={options}
        keyOf={place => place.key}
        resetKey={`places|${waiting?.label ?? ""}`}
        maxCols={2}
        head={arrows => (
          <Heading right={(
            <>
              {arrows}
              {sonos.available && (
                <button type="button" onClick={() => { setWaiting(null); setPicker("rooms"); }} aria-label="Rooms: group and ungroup Sonos rooms"
                  className={`${PILL} border border-foreground/25 text-foreground active:bg-foreground/10`}>
                  <SlidersHorizontal className="h-5 w-5" /> Rooms
                </button>
              )}
              <button type="button" onClick={closeList} aria-label="Close the list of places" className={ICON_BUTTON}><X className="h-6 w-6" /></button>
            </>
          )}>
            {waiting ? `Where should ${waiting.label} play?` : "Play on"}
          </Heading>
        )}
        empty={<p className="px-2 py-3 text-base text-foreground/75">Open Spotify on a speaker, TV or phone and it will show up here.</p>}
        render={place => {
          const isNow = currentPlace?.key === place.key;
          const isTarget = !isNow && !currentPlace && target?.key === place.key;
          return (
            <Row
              label={waiting ? `Play ${waiting.label} on ${place.name}` : isNow ? `${place.name}, playing now` : `Play on ${place.name}`}
              Icon={placeIcon(place)}
              title={place.name}
              detail={isNow ? "Playing now" : isTarget ? "Plays here next" : placeDetail(place, failed)}
              selected={isNow || isTarget}
              busy={playingKey === place.key || (place.here && webPlayback?.status === "starting")}
              disabled={disabledNow}
              onClick={() => void choosePlace(place)}
            />
          );
        }}
      />
    );
  } else if (section === "search") {
    const results = searching && !outage ? search.results : null;
    const top = results ? search.top : null;
    const topKey = top ? `${top.type}:${top.id}` : "";
    const everything = results
      ? [...results.tracks, ...results.artists, ...results.albums, ...results.playlists].filter(item => `${item.type}:${item.id}` !== topKey)
      : [];
    const hidden = hiddenExplicitNote(results, search.allowExplicit);
    // Short (the keyboard up on the landscape tablet): the explicit-songs note steps aside so a row of results fits.
    const short = tab.height > 0 && tab.height < SHORT_TAB_MAX_H;
    // Beside the results when the area is wide and tall enough for all of it (Spotify's "Top result" card), else the
    // first row. Only on a tab tall enough that the bar never steps aside for the search box, so focusing or leaving
    // the box can't swap the card for a row under a finger.
    const topCard = resultKind === "all" && !!top && tab.width >= 1000 && tab.height >= BAR_HIDES_FOCUSED_MAX_H && mainArea.height >= TOP_CARD_MIN_H;
    const coverKind = resultKind === "artists" || resultKind === "albums" || resultKind === "playlists";
    const items = !results ? [] : resultKind === "all" ? (top && !topCard ? [top, ...everything] : everything) : results[resultKind];
    const note = search.message ?? (searching && search.empty && !search.loading ? `Nothing found for "${search.query.trim()}".${hidden ? " Explicit songs are hidden." : ""}` : short ? null : hidden);
    const kinds = results && !search.empty ? (
      // Narrow (a small portrait screen, the arrows beside them): slimmer chips, so all five fit on the line; past that
      // they wrap onto a second line rather than cut "Playlists" off.
      <div className="flex shrink-0 flex-wrap" style={{ gap: GAP_PX }} role="tablist" aria-label="Kind of result">
        {RESULT_KINDS.map(kind => {
          const count = kind.id === "all" ? everything.length + (top ? 1 : 0) : results[kind.id].length;
          return (
            <button key={kind.id} type="button" role="tab" aria-selected={resultKind === kind.id} disabled={count === 0} onClick={() => setResultKind(kind.id)}
              className={`${CHIP} @max-[28rem]:px-3 disabled:opacity-35 ${resultKind === kind.id ? "bg-primary text-primary-foreground" : "bg-foreground/10 text-foreground active:bg-foreground/20"}`}>
              {kind.label}
            </button>
          );
        })}
      </div>
    ) : null;
    // Covers when a row of them fits under the search box, the kinds and the line above (a short screen with the bar's
    // status line showing has no room for one); else the same results as rows, never covers cut off at the bottom.
    // (The kinds count as one line: they only wrap on a screen narrower than any the wall screen opens on.)
    const coversRoom = mainRoom - (48 + GAP_PX) - (kinds ? 48 + GAP_PX : 0) - (note ? (searchNote.height || 20) + GAP_PX : 0);
    const covers = coverKind && (mainRoom === 0 || coversRoom >= COVER_ROW_LEAST_PX);
    const head = (arrows: React.ReactNode) => (
      <div className="flex shrink-0 flex-col" style={{ gap: GAP_PX }}>
        {(kinds || arrows) && <div className="flex min-w-0 items-center gap-2"><div className="@container min-w-0 flex-1">{kinds}</div>{arrows}</div>}
        {note && (
          <p ref={searchNote.ref} role={search.message ? "alert" : undefined} className={`break-words text-sm font-medium ${search.message ? "text-destructive dark:text-red-300" : "text-foreground/70"}`}>{note}</p>
        )}
      </div>
    );
    let body: React.ReactNode;
    if (!searching || outage) {
      body = (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 text-center text-foreground/70">
          <Search className="h-10 w-10" />
          <p className="text-base">{outage ? "Search will be back when Spotify is." : "Find songs, artists, albums and playlists."}</p>
        </div>
      );
    } else if (!results || items.length === 0 && !topCard) {
      body = (
        <>
          {head(null)}
          <div className="flex min-h-0 flex-1 items-start pt-2">
            {search.loading ? <Loader2 className="h-6 w-6 animate-spin text-foreground/60" />
              : search.message ? (
                <button type="button" onClick={search.search} className={`${PILL} bg-primary text-primary-foreground`}>
                  <Search className="h-5 w-5" /> Try again
                </button>
              ) : null}
          </div>
        </>
      );
    } else if (covers) {
      body = <CoverGrid items={items} keyOf={item => `${item.type}:${item.id}`} cover={resultCover} resetKey={`${search.query}|${resultKind}`} head={head} />;
    } else {
      const list = (
        <RowGrid
          items={items}
          keyOf={item => `${item.type}:${item.id}`}
          resetKey={`${search.query}|${resultKind}`}
          maxCols={topCard ? 1 : 2}
          head={topCard ? undefined : head}
          render={item => resultRow(item, resultKind === "all"
            ? `${`${item.type}:${item.id}` === topKey ? `Top result · ${item.clean ? "Clean · " : ""}` : ""}${resultDetail(item)}`
            : item.type === "artist" ? "Artist" : item.subtitle.replace(/^Playlist · /, ""))}
        />
      );
      body = topCard && top ? (
        <>
          {head(null)}
          <div className="flex min-h-0 flex-1 gap-4">
            <div className="flex w-[38%] shrink-0 flex-col">
              <h3 className="flex h-10 shrink-0 items-center text-lg font-semibold">Top result</h3>
              <button
                type="button"
                aria-label={`Top result: ${resultLabel(top)}`}
                onClick={() => void playResult(top)}
                disabled={disabledNow}
                className="flex items-center gap-3 rounded-xl bg-foreground/10 p-3 text-left active:bg-foreground/20 disabled:opacity-60"
              >
                <Art src={top.imageUrl} round={top.type === "artist"} Icon={resultIcon(top.type)} className="h-20 w-20 shadow-md" />
                <span className="min-w-0 flex-1">
                  <FitText className="text-xl font-semibold leading-tight text-foreground" min={0.7}>{top.name}</FitText>
                  {/* The card can grow, so the artists wrap rather than end in "…" (a "Clean" mark takes some of the line). */}
                  <span className="mt-1 flex items-baseline gap-1.5 text-sm text-foreground/70">
                    {top.explicit && <span className="shrink-0 rounded-sm bg-foreground/20 px-1 text-xs font-semibold text-foreground" aria-label="Explicit">E</span>}
                    {top.clean && <span className="shrink-0 text-xs font-semibold text-foreground">Clean</span>}
                    <FitText className="min-w-0" min={0.8}>{resultDetail(top)}</FitText>
                  </span>
                </span>
                <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground shadow">
                  {playingKey === topKey ? <Loader2 className="h-5 w-5 animate-spin" /> : <Play className="h-5 w-5 translate-x-[6%]" fill="currentColor" />}
                </span>
              </button>
            </div>
            <div className="flex min-w-0 flex-1 flex-col">
              <RowGrid
                items={items}
                keyOf={item => `${item.type}:${item.id}`}
                resetKey={`${search.query}|${resultKind}`}
                maxCols={1}
                head={arrows => <div className="flex h-10 shrink-0 items-center"><h3 className="flex-1 text-lg font-semibold">Songs and more</h3>{arrows}</div>}
                render={item => resultRow(item, resultDetail(item))}
              />
            </div>
          </div>
        </>
      ) : list;
    }
    main = (
      <>
        <form
          role="search"
          onSubmit={event => { event.preventDefault(); search.search(); searchInput.current?.blur(); }}
          className="flex h-12 shrink-0 items-center gap-2 rounded-full bg-foreground/10 pl-4 pr-1 ring-2 ring-transparent focus-within:ring-primary"
        >
          <Search className="h-5 w-5 shrink-0 text-foreground/70" />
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
            disabled={outage || inert}
            onChange={event => search.setQuery(event.target.value)}
            onFocus={() => setSearchFocused(true)}
            onBlur={() => setSearchFocused(false)}
            placeholder="What do you want to play?"
            aria-label="Search Spotify"
            className="h-12 min-w-0 flex-1 bg-transparent text-lg font-medium text-foreground outline-none placeholder:text-foreground/55 [&::-webkit-search-cancel-button]:hidden"
          />
          {search.loading && <Loader2 className="h-5 w-5 shrink-0 animate-spin text-foreground/70" />}
          {search.query && (
            <button type="button" aria-label="Clear search" onClick={() => { search.clear(); searchInput.current?.focus(); }} className={ICON_BUTTON}>
              <X className="h-5 w-5" />
            </button>
          )}
        </form>
        {body}
      </>
    );
  } else if (section === "library") {
    const libraryItems: Array<{ spotify: MusicPlaylist } | { sonos: SonosFavorite }> = who === SONOS_FILTER
      ? favorites.map(item => ({ sonos: item }))
      : who
        ? state.playlists.filter(item => item.people?.includes(who)).map(item => ({ spotify: item }))
        : [...state.playlists.map(item => ({ spotify: item })), ...favorites.map(item => ({ sonos: item }))];
    main = (
      <RowGrid
        items={libraryItems}
        keyOf={item => ("sonos" in item ? `sonos:${item.sonos.kind}:${item.sonos.id}` : item.spotify.id)}
        resetKey={`library|${who ?? ""}`}
        maxCols={3}
        colGapPx={TRAILING_COL_GAP_PX}
        head={arrows => (
          <div className="flex shrink-0 flex-col" style={{ gap: GAP_PX }}>
            <Heading right={arrows}>Your Library</Heading>
            {filterChips}
            {tagHint}
          </div>
        )}
        empty={emptyMusic}
        render={item => "sonos" in item ? (
          <Row
            label={`Play ${item.sonos.name}, a Sonos Favorite`}
            Icon={item.sonos.kind === "playlist" ? ListMusic : Speaker}
            image={item.sonos.imageUrl}
            title={item.sonos.name}
            detail={item.sonos.kind === "playlist" ? "Sonos playlist" : "Sonos Favorite"}
            busy={playingKey === `sonos:${item.sonos.id}`}
            disabled={disabledNow}
            onClick={() => void playFavorite(item.sonos)}
          />
        ) : (
          <Row
            label={`Play ${item.spotify.name}`}
            Icon={ListMusic}
            image={item.spotify.imageUrl}
            title={item.spotify.name}
            detail={["Playlist", !who && item.spotify.people?.length ? whose(item.spotify.people) : "", item.spotify.trackCount !== null ? `${item.spotify.trackCount} songs` : ""].filter(Boolean).join(" · ")}
            busy={playingKey === `playlist:${item.spotify.id}`}
            disabled={outage || disabledNow}
            onClick={() => void playPlaylist(item.spotify)}
            trailing={
              <button type="button" aria-label={`Shuffle ${item.spotify.name}`} onClick={() => void playPlaylist(item.spotify, true)}
                disabled={outage || disabledNow} className={`${ICON_BUTTON} text-foreground/75`}>
                {playingKey === `shuffle:${item.spotify.id}` ? <Loader2 className="h-5 w-5 animate-spin text-primary" /> : <Shuffle className="h-5 w-5" />}
              </button>
            }
          />
        )}
      />
    );
  } else {
    // Home: chips for whose music (like Spotify's), then shelves: the household's
    // playlists, each person's, Sonos Favorites (as many as fit); a chip shows just that shelf.
    const shelves: ShelfSpec<MusicPlaylist | SonosFavorite>[] = [];
    if (state.playlists.length && !who) {
      shelves.push({ key: "all", title: "Your playlists", items: state.playlists, keyOf: item => item.id, cover: (item, px) => playlistCover(item as MusicPlaylist, px), onShowAll: () => showLibrary(null) });
    }
    for (const name of who && who !== SONOS_FILTER ? [who] : who ? [] : people) {
      shelves.push({
        key: `person:${name}`, title: name === FAMILY_PERSON ? "Family playlists" : `${name}'s playlists`,
        items: state.playlists.filter(item => item.people?.includes(name)), keyOf: item => item.id,
        cover: (item, px) => playlistCover(item as MusicPlaylist, px, false), onShowAll: who ? undefined : () => showLibrary(name),
      });
    }
    if (favorites.length && (!who || who === SONOS_FILTER)) {
      shelves.push({ key: "sonos", title: "Sonos Favorites", items: favorites, keyOf: item => `sonos:${(item as SonosFavorite).kind}:${item.id}`, cover: (item, px) => favoriteCover(item as SonosFavorite, px), onShowAll: who ? undefined : () => showLibrary(SONOS_FILTER) });
    }
    // A short screen: while the bar's status line takes its height from here, the chips (and the tagging hint) step
    // aside if they'd shrink the shelf, so the covers keep their size; at any time, rather than leave no covers at all.
    const headPx = (filterChips ? CHIP_ROW_PX + GAP_PX : 0) + (tagHint ? TAG_HINT_PX + GAP_PX : 0);
    const headCosts = mainRoom > 0 && headPx > 0 && shelfFit(mainRoom - headPx) < shelfFit(mainRoom);
    const headAside = headCosts && (!!statusLine || shelfFit(mainRoom - headPx) === 0);
    main = (
      <>
      {!headAside && filterChips}
      {!headAside && tagHint}
      <Shelves
        shelves={shelves}
        empty={emptyMusic}
      />
      </>
    );
  }

  // ── the now-playing bar ──
  const PlaceIcon = placeIcon(currentPlace ?? target);
  const playBusy = busy === "play" || busy === "pause";
  const canSkip = sonosOwn ? true : !!spotifyNow?.canSkip;
  const whereText = outage && !sonos.available ? "Can't reach Spotify"
    : currentPlace ? currentPlace.name
    : target ? target.name
    : noPlaces ? "No speakers on" : "Choose where to play";
  const whereLead = currentPlace ? (shown?.isPlaying ? "Playing on" : "Paused on") : target ? "Plays on" : "";
  // A fixed place with nothing on it has nothing to pick up: Play starts from a playlist or a search there.
  const playDisabled = (outage && !sonosOwn) || noPlaces || busy !== null || inert || (fixed && !shown);
  const prevDisabled = (outage && !sourceGroup) || !shown || inert;
  const nextDisabled = (outage && !sonosOwn) || !shown || !canSkip || inert;
  const title = shown ? shown.title : outage || limited ? "Can't see what's playing" : "Nothing playing";
  const subtitle = shown ? shown.subtitle : limited && !outage ? "Pick a playlist or search." : outage ? "Try again in a moment." : noPlaces ? "Open Spotify on a speaker or phone first." : "Pick a playlist or search.";
  // How far in: Spotify's clock, or the Sonos group's own when it plays something of its own.
  const ownClock = sonosOwn && clockGroup?.id === sonosOwn.id && groupProgress !== null && sonosOwn.nowPlaying?.durationMs
    ? { at: groupProgress, of: sonosOwn.nowPlaying.durationMs } : null;
  const clock = ownClock ?? (!sonosOwn && spotifyNow?.durationMs && progress !== null ? { at: progress, of: spotifyNow.durationMs } : null);
  const percent = clock ? Math.min(100, (clock.at / clock.of) * 100) : null;
  // Shuffle and repeat for what the buttons control: the Sonos group's, else Spotify's.
  const serverModes = sourceGroup ? sourceGroup.playModes ?? null : spotifyNow?.playModes ?? null;
  const modes = modesShown && Date.now() - modesShown.at < 8_000 ? modesShown.modes : serverModes;
  const modesDisabled = !shown || busy !== null || (outage && !sourceGroup) || inert;
  const dragVolume = (value: number) => {
    if (volumeGroup) sonos.setState(prev => prev && { ...prev, groups: prev.groups.map(g => (g.id === volumeGroup.id ? { ...g, volume: value } : g)) });
    else setVolume(value);
  };
  const volumeLabel = currentPlace ? `Volume on ${currentPlace.name}` : "Volume";
  const playIcon = (px: string) => playBusy
    ? <Loader2 className={`${px} animate-spin`} />
    : shown?.isPlaying ? <Pause className={px} fill="currentColor" /> : <Play className={`${px} translate-x-[6%]`} fill="currentColor" />;

  const RepeatIcon = modes?.repeat === "one" ? Repeat1 : Repeat;
  const modeButton = (action: "shuffle" | "repeat", big: boolean) => {
    const on = action === "shuffle" ? !!modes?.shuffle : !!modes && modes.repeat !== "off";
    const label = action === "shuffle"
      ? (on ? "Shuffle is on. Turn it off" : "Shuffle")
      : modes?.repeat === "one" ? "Repeating this song. Repeat all" : modes?.repeat === "all" ? "Repeating all. Stop repeating" : "Repeat this song";
    const Icon = action === "shuffle" ? Shuffle : RepeatIcon;
    return (
      <button type="button" aria-label={label} aria-pressed={on} onClick={() => void changeModes(action)} disabled={modesDisabled}
        className={`${ICON_BUTTON} ${big ? "h-14 w-14" : ""} ${on ? "bg-primary text-primary-foreground" : "text-foreground"}`}>
        <Icon className={big ? "h-7 w-7" : "h-6 w-6"} strokeWidth={2.2} />
      </button>
    );
  };
  const whereButton = (wide: boolean) => fixed ? (
    // One fixed place: where it plays, with nothing to change.
    <span className={`flex min-h-12 min-w-0 items-center gap-2 rounded-full bg-primary/15 px-3 text-foreground ${wide ? "max-w-full" : narrowBar ? "max-w-[8.5rem]" : "max-w-[15rem]"}`}
      aria-label={`${whereLead ? `${whereLead} ` : "Plays on "}${whereText}`}>
      {/* A narrow bar gives the icon's room to the volume. */}
      {(wide || !narrowBar) && <PlaceIcon className="h-5 w-5 shrink-0 text-primary" />}
      <FitText className="text-sm font-semibold" min={0.8}>
        {wide && whereLead && <span className="font-normal opacity-80">{whereLead} </span>}{whereText}
      </FitText>
    </span>
  ) : (
    <button
      type="button"
      onClick={openPlaces}
      disabled={outage && !sonos.available}
      aria-expanded={picker !== null}
      aria-label={`${whereLead ? `${whereLead} ` : ""}${whereText}. Change where music plays`}
      className={`flex min-h-12 min-w-0 items-center gap-2 rounded-full px-3 text-left disabled:opacity-50 ${picker ? "bg-primary text-primary-foreground" : "bg-primary/15 text-foreground active:bg-primary/25"} ${wide ? "max-w-full" : "max-w-[15rem]"}`}
    >
      <PlaceIcon className={`h-5 w-5 shrink-0 ${picker ? "" : "text-primary"}`} />
      <FitText className="text-sm font-semibold" min={0.8}>
        {wide && whereLead && <span className="font-normal opacity-80">{whereLead} </span>}{whereText}
      </FitText>
    </button>
  );

  const retry = statusLine?.kind === "problem" && status?.retry && !picker ? status.retry : null;
  const instead = retry ? places.find(place => place.ready && place.key !== retry.from.key && !failed.has(place.key)) ?? null : null;
  const narrowBar = tab.width > 0 && tab.width < NARROW_BAR_MAX_W;
  const notice = statusLine && (
    <div
      role={statusLine.kind === "problem" && !status?.setup ? "alert" : "status"}
      className={`flex min-h-14 shrink-0 items-center gap-2 py-1 pl-3 pr-1 text-sm font-semibold ${statusLine.kind === "problem"
        ? (status?.setup ? "bg-amber-100 text-amber-950 dark:bg-amber-950/80 dark:text-amber-50" : "bg-red-100 text-red-900 dark:bg-red-950/80 dark:text-red-100")
        : statusLine.kind === "ok" ? "bg-emerald-100 text-emerald-900 dark:bg-emerald-950/80 dark:text-emerald-100"
        : "bg-foreground/5 text-foreground"}`}
    >
      {statusLine.kind === "busy" ? <Loader2 className="h-5 w-5 shrink-0 animate-spin text-primary" />
        : statusLine.kind === "ok" ? <CheckCircle2 className="h-5 w-5 shrink-0" />
        : statusLine.kind === "info" ? <Info className="h-5 w-5 shrink-0 text-primary" /> : <AlertCircle className="h-5 w-5 shrink-0" />}
      <span className="min-w-[33%] flex-1 break-words leading-snug" title={statusLine.text}>
        {statusLine.kind === "problem" ? (() => { const parts = splitMessage(statusLine.text); return <>{parts.head}{parts.rest && !status?.setup && <span className="font-normal"> {parts.rest}</span>}</>; })() : statusLine.text}
        {statusLine.kind === "busy" && slow && <span className="font-normal opacity-75"> Waking a speaker can take up to 20 seconds.</span>}
      </span>
      {retry && instead && (
        <button type="button" onClick={() => void retryOn(instead)} disabled={disabledNow}
          aria-label={`Play ${retry.what.label === MOVED ? "the music" : retry.what.label} on ${instead.name} instead`}
          className="flex h-12 min-w-0 max-w-[14rem] items-center gap-2 rounded-full bg-primary px-4 text-base font-semibold text-primary-foreground active:scale-95 disabled:opacity-50">
          {playingKey === instead.key ? <Loader2 className="h-5 w-5 shrink-0 animate-spin" /> : null}
          <FitText min={0.75}>Play on {instead.name}</FitText>
        </button>
      )}
      {retry && (
        <button type="button"
          onClick={() => { setWaiting({ label: retry.what.label, play: async place => { await playIn(place, retry.what, retry.after); } }); setPicker("places"); setNowOpen(false); setStatus(null); }}
          className={`${PILL} border border-current/30 active:bg-black/10`}>
          {instead ? "Other places" : "Pick a place"}
        </button>
      )}
      {status?.setup && (
        <button type="button" onClick={() => setFixRoom(status.setup ?? null)} aria-label={`Fix ${status.setup}`} className={`${PILL} max-w-[12rem] border border-current/30 active:bg-black/10`}>
          <FitText min={0.75}>{narrowBar ? "Fix" : `Fix ${status.setup}`}</FitText>
        </button>
      )}
      {statusLine.kind !== "busy" && status && (
        <button type="button" aria-label="Dismiss" onClick={() => setStatus(null)} className={ICON_BUTTON}>
          <X className="h-5 w-5" />
        </button>
      )}
    </div>
  );

  const { width: tabWidth, height: tabHeight } = tab;
  const sideNav = tabWidth >= SIDE_NAV_MIN_W || tabWidth === 0;
  const hideBar = searchFocused && section === "search" && !picker && tabHeight > 0 && tabHeight < BAR_HIDES_FOCUSED_MAX_H;
  const barVolume = volumeNow !== null && tabWidth >= BAR_VOLUME_MIN_W;
  const barModes = fixed ? tabWidth >= BAR_MODES_FIXED_MIN_W : barVolume && tabWidth >= BAR_MODES_MIN_W;
  // The height left over the bar; too little for the column's three 48 px rows, they sit side by side as icons.
  const areaHeight = tabHeight - (hideBar ? 0 : BAR_PX + GAP_PX + 4 + (notice ? NOTICE_PX : 0));
  const tinyNav = sideNav && tabHeight > 0 && areaHeight < SIDE_NAV_MIN_H;
  // Narrow and short (an 8" tablet in landscape): the three as icons in a slim column, so the main area keeps its height.
  // Not when even that column doesn't fit (the keyboard up), which keeps the row across the top.
  const slimNav = !sideNav && tabHeight > 0 && tabHeight < SLIM_NAV_MAX_H && areaHeight >= SIDE_NAV_MIN_H;
  const iconNav = tinyNav || slimNav;

  const bar = (
    <div className={`shrink-0 overflow-hidden rounded-2xl ${GLASS}`}>
      {notice}
      {percent !== null && (
        <div className="h-1 bg-foreground/15" aria-hidden><div className="h-full bg-primary" style={{ width: `${percent}%` }} /></div>
      )}
      <div className="flex h-[4.5rem] items-center gap-3 px-2">
        <button type="button" onClick={() => setNowOpen(true)} aria-label={`${title}. Open what's playing`}
          className="@container flex h-16 min-w-0 flex-1 basis-0 items-center gap-3 rounded-xl px-1 text-left active:bg-foreground/10">
          {/* A narrow bar (a small portrait screen) gives the cover's room to the words. */}
          <Art src={shown?.imageUrl} className="h-14 w-14 shadow @max-[16rem]:hidden" />
          {/* The whole title and who it's by: they wrap and get smaller together until both fit the bar, never "…". */}
          <FitBlock className="max-h-16 min-w-0 flex-1 text-foreground" max={16} min={11} lineHeight={1.25} contentKey={`${title}|${subtitle ?? ""}`}>
            <span className="block font-semibold">{title}</span>
            {subtitle && <span className="block text-[0.875em] text-foreground/70">{subtitle}</span>}
          </FitBlock>
        </button>
        <div className="flex shrink-0 items-center gap-1">
          {barModes && modeButton("shuffle", false)}
          <button type="button" aria-label="Previous song" onClick={() => void control("previous")} disabled={prevDisabled} className={ICON_BUTTON}>
            <SkipBack className="h-6 w-6" fill="currentColor" />
          </button>
          <button type="button" aria-label={shown?.isPlaying ? "Pause" : "Play"} onClick={togglePlay} disabled={playDisabled}
            className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-foreground text-background shadow active:scale-95 disabled:opacity-40">
            {playIcon("h-6 w-6")}
          </button>
          <button type="button" aria-label="Next song" onClick={skip} disabled={nextDisabled} className={ICON_BUTTON}>
            <SkipForward className="h-6 w-6" fill="currentColor" />
          </button>
          {barModes && modeButton("repeat", false)}
        </div>
        <div className="flex min-w-0 flex-1 basis-0 items-center justify-end gap-2">
          {barVolume && volumeNow !== null && (
            <VolumeSlider value={volumeNow} label={volumeLabel} onDrag={dragVolume} onSet={setVolumeTo} draggingRef={draggingVolume} className="w-44 shrink" disabled={inert} />
          )}
          {whereButton(false)}
        </div>
      </div>
    </div>
  );

  // The full now-playing view: one tap from the bar, one tap back.
  const landscapeNow = tabWidth > tabHeight;
  // A short landscape screen: one line of title, and back / play / next, the volume and the place on one row.
  const compactNow = landscapeNow && tabHeight > 0 && tabHeight < NOW_COMPACT_MAX_H;
  const nowArt = compactNow
    ? Math.max(72, Math.min(280, tabHeight - 48 - 24, tabWidth * 0.3, tabWidth - 48 - 24 - NOW_COMPACT_ROW_PX))
    : Math.max(96, Math.min(landscapeNow ? 340 : 420, landscapeNow ? tabHeight - 140 : tabWidth - 96, landscapeNow ? tabWidth * 0.38 : tabHeight - 420));
  const nowControls = (
    <div className={`flex items-center ${compactNow ? "gap-1" : "justify-center gap-6"}`}>
      {modeButton("shuffle", !compactNow)}
      <button type="button" aria-label="Previous song" onClick={() => void control("previous")} disabled={prevDisabled} className={compactNow ? ICON_BUTTON : `${ICON_BUTTON} h-14 w-14`}>
        <SkipBack className={compactNow ? "h-6 w-6" : "h-7 w-7"} fill="currentColor" />
      </button>
      <button type="button" aria-label={shown?.isPlaying ? "Pause" : "Play"} onClick={togglePlay} disabled={playDisabled}
        className={`flex shrink-0 items-center justify-center rounded-full bg-foreground text-background shadow-lg active:scale-95 disabled:opacity-40 ${compactNow ? "h-14 w-14" : "h-[4.5rem] w-[4.5rem]"}`}>
        {playIcon(compactNow ? "h-6 w-6" : "h-8 w-8")}
      </button>
      <button type="button" aria-label="Next song" onClick={skip} disabled={nextDisabled} className={compactNow ? ICON_BUTTON : `${ICON_BUTTON} h-14 w-14`}>
        <SkipForward className={compactNow ? "h-6 w-6" : "h-7 w-7"} fill="currentColor" />
      </button>
      {modeButton("repeat", !compactNow)}
    </div>
  );
  const nowView = nowOpen && (
    <div className="absolute inset-0 z-20 flex flex-col overflow-hidden rounded-2xl border border-white/40 bg-white/92 shadow-2xl backdrop-blur-2xl dark:border-white/10 dark:bg-neutral-950/92" role="dialog" aria-label="Now playing">
      <div className={`flex shrink-0 items-center gap-2 px-2 ${compactNow ? "h-12" : "h-14"}`}>
        <button type="button" aria-label="Close what's playing" onClick={() => setNowOpen(false)} className={ICON_BUTTON}><ChevronDown className="h-7 w-7" /></button>
        <span className="min-w-0 flex-1 whitespace-nowrap text-center text-sm font-semibold uppercase tracking-wider text-foreground/70">Now playing</span>
        <span className="w-12" />
      </div>
      {notice}
      <div className={`flex min-h-0 flex-1 items-center justify-center ${compactNow ? "gap-6 px-6 pb-4" : "gap-8 px-8 pb-6"} ${landscapeNow ? "flex-row" : "flex-col"}`}>
        <Art src={shown?.imageUrl} px={nowArt} className="rounded-lg shadow-xl" />
        <div className={`flex min-w-0 flex-col ${compactNow ? "max-w-3xl flex-1 gap-2" : landscapeNow ? "max-w-xl flex-1 gap-4" : "w-full max-w-xl gap-4"}`}>
          <div className="min-w-0">
            <p className={`break-words font-semibold leading-tight text-foreground ${compactNow ? "text-xl" : "text-2xl"}`}>{title}</p>
            <p className={`break-words text-foreground/70 ${compactNow ? "text-base" : "text-lg"}`}>{subtitle}</p>
          </div>
          {percent !== null && clock ? (
            <div>
              <div className="h-1.5 overflow-hidden rounded-full bg-foreground/15"><div className="h-full rounded-full bg-primary" style={{ width: `${percent}%` }} /></div>
              <div className="mt-1 flex justify-between text-sm tabular-nums text-foreground/70"><span>{clockOf(clock.at)}</span><span>{clockOf(clock.of)}</span></div>
            </div>
          ) : null}
          {compactNow ? (
            <div className="flex min-w-0 items-center gap-3">
              {nowControls}
              {volumeNow !== null
                ? <VolumeSlider value={volumeNow} label={volumeLabel} onDrag={dragVolume} onSet={setVolumeTo} draggingRef={draggingVolume} className="min-w-[8rem] flex-1" disabled={inert} />
                : <span className="flex-1" />}
              {whereButton(false)}
            </div>
          ) : (
            <>
              {nowControls}
              {volumeNow !== null && <VolumeSlider buttons value={volumeNow} label={volumeLabel} onDrag={dragVolume} onSet={setVolumeTo} draggingRef={draggingVolume} disabled={inert} />}
              <div className="flex justify-center">{whereButton(true)}</div>
            </>
          )}
        </div>
      </div>
    </div>
  );

  const nav = (
    <nav aria-label="Music" className={`shrink-0 rounded-2xl p-2 ${GLASS} ${tinyNav ? "flex w-52 items-start justify-around gap-1" : slimNav ? "flex flex-col gap-1" : sideNav ? "flex w-52 flex-col gap-1" : "grid grid-cols-3 gap-1"}`}>
      {SECTIONS.map(({ id, label, Icon }) => {
        const on = section === id && !picker;
        return (
          <button key={id} type="button" onClick={() => goTo(id)} aria-current={on ? "page" : undefined} aria-label={iconNav ? label : undefined}
            className={`flex h-12 shrink-0 items-center gap-3 rounded-xl text-base font-semibold ${iconNav ? "w-12 justify-center" : `min-w-0 px-3 ${sideNav ? "" : "justify-center"}`} ${on ? "bg-foreground/10 text-foreground" : "text-foreground/65 active:bg-foreground/10"}`}>
            <Icon className="h-6 w-6 shrink-0" strokeWidth={on ? 2.5 : 2} />
            {!iconNav && <span className="whitespace-nowrap">{label}</span>}
          </button>
        );
      })}
    </nav>
  );

  return (
    <div ref={tab.ref} className="relative flex h-full min-h-0 flex-col gap-3">
      <div className={`flex min-h-0 flex-1 gap-3 ${sideNav || slimNav ? "" : "flex-col"}`}>
        {nav}
        <section ref={mainArea.ref} className={`flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-2xl p-3 ${GLASS}`} style={{ gap: GAP_PX }}>
          {main}
        </section>
      </div>
      {!hideBar && bar}
      {nowView}
      {fixRoom && <KioskSonosFix room={fixRoom} onClose={() => setFixRoom(null)} />}
    </div>
  );
}

// ── Home's Music tile (pages/Kiosk.tsx → components/kiosk/KioskHomeTiles.tsx) ──
// What's playing with play/pause, and each person's tagged playlists as one-tap
// play. The same endpoints and the same "where does it play" rule as this tab:
// where music is now, else the place picked last on this screen, else the
// household's default place, else the only place. With no clear place, the
// tile hands over to the Music tab, which asks.

export interface QuickPlaylist { id: string; name: string; imageUrl: string | null; person: string }
export interface QuickMusic {
  /** Spotify isn't set up or connected: the tile hides. */
  unavailable: boolean;
  /** The first answer came back (or failed): until then Home keeps the tile's slot as it was last time. */
  loaded: boolean;
  nowPlaying: { title: string; subtitle: string; imageUrl: string | null; isPlaying: boolean } | null;
  /** Where the next thing plays ("Sport Court"), when that's clear. */
  placeName: string | null;
  /** One per tagged person (their first playlist), in name order, then the rest of each person's. */
  playlists: QuickPlaylist[];
  busy: string | null;
  /** A short line after a tap: "Playing Holden's mix on Sport Court", or what went wrong. */
  status: { ok: boolean; text: string } | null;
  toggle: () => Promise<void>;
  /** Plays it where it should go; resolves false when there's no clear place (open the Music tab to pick one). */
  play: (playlist: QuickPlaylist) => Promise<boolean>;
  /** A made-up song (the gym screen's preview in the app): its buttons show, switched off. */
  inactive?: boolean;
}

/**
 * Lives in Kiosk, not in Home, so going back to Home doesn't start over (the
 * tile used to vanish and reappear on every visit). `enabled`: poll only while
 * Home is showing; what's known is kept in between. `source`: as MusicTab's (the
 * gym screen's resting view wears this tile for its own room).
 */
export function useQuickMusic(enabled = true, source: MusicSource = KITCHEN_MUSIC): QuickMusic {
  const fixed = !!source.fixed;
  const sample = source.sample ?? null;
  const [state, setState] = useState<MusicState | null>(() => sample?.state ?? null);
  const [loaded, setLoaded] = useState(!!sample);
  const [busy, setBusy] = useState<string | null>(null);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const sonos = useSonosRooms(enabled && !fixed);

  const load = useCallback(async () => {
    if (sample) return;
    try {
      const response = await fetch(`${source.base}${musicPollQuery()}`, { cache: "no-store", signal: AbortSignal.timeout(MUSIC_POLL_TIMEOUT_MS) });
      if (!response.ok) throw new Error(String(response.status));
      const answer = await response.json() as MusicState;
      setState({ ...answer, nowPlaying: heldSpotify(answer.nowPlaying) });
    } catch { /* keep what we had; the tile just doesn't change */ }
    setLoaded(true);
  }, [sample, source.base]);
  useMusicPoll(load, enabled && !sample, !!state?.nowPlaying?.isPlaying);
  // As the Music tab: whether music is on anywhere, for the numbers in the voice log.
  const anythingPlaying = !enabled || sample || !state ? null
    : !!state.nowPlaying?.isPlaying || (sonos.available ? sonos.state?.groups ?? [] : []).some(group => group.playback === "playing");
  useEffect(() => { if (anythingPlaying !== null) noteMusicPlaying(anythingPlaying); }, [anythingPlaying]);
  useEffect(() => {
    if (!status) return;
    const timer = window.setTimeout(() => setStatus(null), status.ok ? OK_MS : PROBLEM_MS);
    return () => window.clearTimeout(timer);
  }, [status]);

  const send = useCallback(async (action: string, body: object = {}): Promise<string | null> => {
    if (sample) return sample.note;
    setBusy(action);
    try {
      const response = await fetch(`${source.base}/${action}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(fixed ? body : withLastRooms(action, body)) });
      const answer = await response.json().catch(() => null) as { ok?: boolean; error?: string } | null;
      return response.ok && answer?.ok === true ? null : answer?.error ?? "Spotify isn't available right now. Try again in a moment.";
    } catch {
      return "No connection. Check the tablet's Wi-Fi, then try again.";
    } finally {
      setBusy(null);
      noteMusicCommand();
    }
  }, [fixed, sample, source.base]);

  const unavailable = !state || (!!state.problem && (fixed ? BLOCKING_FIXED : BLOCKING).has(state.problem));
  const rooms = sonos.available ? sonos.state?.rooms ?? [] : [];
  const groups = sonos.available ? sonos.state?.groups ?? [] : [];
  const speakers = state?.speakers ?? [];
  const spotifyNow = state?.nowPlaying ?? null;
  const activeSpeaker = spotifyNow?.speaker ?? speakers.find(speaker => speaker.isActive) ?? null;
  // A fixed place (the gym screen's room) is the only place; the server knows where it is.
  const fixedPlace: Place | null = fixed && state?.place
    ? { key: "fixed", name: state.place.name, detail: "", type: "Speaker", roomIds: null, deviceId: null, ready: true }
    : null;
  const places = state && (!state.problem || state.problem === "rate_limited") ? (fixed ? (fixedPlace ? [fixedPlace] : []) : placesFrom(rooms, groups, speakers, false)) : [];
  const failed = failedNow();
  const usable = (place: Place | undefined) => (place && !failed.has(place.key) ? place : undefined);
  // The Music tab's rule (./musicNow.ts): a paused Sonos group shows paused, so the button offers Play.
  const { sourceGroup, shown: nowPlaying } = whatsPlaying({ spotifyNow, activeSpeaker, rooms, groups, groupName: group => groupPlace(group, rooms).name, lastRoomIds: lastRoomsFor(sonos.state?.lastRoomIds) });
  // Where music is now: the group Play/Pause controls (playing, or paused with music on it), else Spotify's active speaker.
  const roomOfSpeaker = activeSpeaker ? rooms.find(room => placeName(room.name) === placeName(activeSpeaker.name)) : undefined;
  const speakerGroup = roomOfSpeaker ? groups.find(group => group.roomIds.includes(roomOfSpeaker.id)) ?? null : null;
  const current: Place | undefined = sourceGroup ? groupPlace(sourceGroup, rooms)
    : speakerGroup ? groupPlace(speakerGroup, rooms)
    : activeSpeaker ? places.find(place => place.deviceId === activeSpeaker.id) : undefined;
  const defaultName = state?.defaultPlace ? placeName(state.defaultPlace) : null;
  const target = fixed ? (unavailable ? null : fixedPlace) : usable(current)
    ?? usable(places.find(place => place.key === readLastPlace()))
    ?? (defaultName ? usable(places.find(place => (place.key === "everywhere" ? defaultName === "everywhere" : placeName(place.name) === defaultName))) : undefined)
    ?? (places.length === 1 ? usable(places[0]) : undefined)
    ?? null;


  // Tagged playlists, a person at a time: everyone's first one before anyone's second.
  const byPerson = new Map<string, QuickPlaylist[]>();
  for (const playlist of state?.playlists ?? []) {
    for (const person of playlist.people ?? []) {
      const list = byPerson.get(person) ?? [];
      list.push({ id: playlist.id, name: playlist.name, imageUrl: playlist.imageUrl, person });
      byPerson.set(person, list);
    }
  }
  const people = [...byPerson.keys()].sort((a, b) => a.localeCompare(b));
  const playlists: QuickPlaylist[] = [];
  for (let round = 0; people.some(person => byPerson.get(person)!.length > round); round++) {
    for (const person of people) { const item = byPerson.get(person)![round]; if (item) playlists.push(item); }
  }

  /**
   * Like the Music tab's Play/Pause: the button spins until the server answers, then shows what it
   * did and keeps that for a few seconds (./musicHold.ts); a failure says why. The Sonos rooms are
   * read again afterwards, since a group changed.
   */
  const playingNow = !!nowPlaying?.isPlaying;
  const sourceRooms = sourceGroup?.roomIds.join(",") ?? null;
  const setSonos = sonos.setState;
  const toggle = useCallback(async () => {
    const after = !playingNow;
    const problem = await send(after ? "play" : "pause", after && !fixed ? { deviceId: null } : {});
    if (problem) {
      setStatus({ ok: false, text: problem });
    } else {
      const roomIds = sourceRooms ? sourceRooms.split(",") : null;
      holdPlayback({ playing: after, roomIds, spotify: !roomIds });
      setSonos(prev => prev && { ...prev, groups: heldGroups(prev.groups) });
      setState(current => current && { ...current, nowPlaying: heldSpotify(current.nowPlaying) });
    }
  }, [send, playingNow, sourceRooms, setSonos, fixed]);

  const play = useCallback(async (playlist: QuickPlaylist) => {
    if (!target) return false;
    // A fixed place: the server plays it in its own room, so nothing says where.
    const at = fixed ? {} : target.roomIds ? { roomIds: target.roomIds } : { deviceId: target.deviceId };
    setStatus({ ok: true, text: `Starting ${playlist.name}…` });
    const problem = await send("play", { playlistId: playlist.id, ...at });
    if (problem) { setStatus({ ok: false, text: problem }); return true; }
    if (!fixed) rememberPlace(target.key);
    setStatus({ ok: true, text: `Playing ${playlist.name} on ${target.name}` });
    return true;
  }, [send, target, fixed]);

  return { unavailable, loaded, nowPlaying, placeName: target?.name ?? null, playlists, busy, status, toggle, play, inactive: !!sample };
}
