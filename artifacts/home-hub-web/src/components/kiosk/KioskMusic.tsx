import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { DEVICE_NAME, WEB_PLAYBACK_MESSAGES, type WebPlayback } from "@/components/music/useWebPlayback";
import { SonosRooms, useSonosRooms, type SonosFavorite, type SonosRoom } from "@/components/kiosk/KioskSonosRooms";
import { hiddenExplicitNote, resultKindLabel, useMusicSearch, type MusicSearchResult } from "@/components/music/useMusicSearch";
import {
  Cast, Check, ChevronLeft, ChevronRight, Disc3, Laptop, ListMusic, Loader2, Mic2, Music, Pause, Play, Search, SkipBack,
  SkipForward, Smartphone, Speaker, Tv, Volume1, Volume2, X, type LucideIcon,
} from "lucide-react";

// The wall screen's Music tab: a remote for the household's Spotify speakers.
// It talks only to /api/kiosk/music*; the server holds the Spotify login.
// Anything going wrong here stays inside this tab.
//
// Nothing on the wall screen scrolls. The tab is a search box, the player,
// and one area below that shows playlists, search results or speakers, a
// page at a time, sized to however much room the screen has.

interface MusicSpeaker { id: string; name: string; type: string; isActive: boolean; volumePercent: number | null; supportsVolume: boolean }
interface MusicNowPlaying {
  isPlaying: boolean; title: string; subtitle: string; imageUrl: string | null;
  durationMs: number | null; progressMs: number | null; speaker: MusicSpeaker | null; canSkip: boolean;
}
interface MusicPlaylist { id: string; name: string; imageUrl: string | null; trackCount: number | null }
interface MusicState {
  problem: string | null;
  message: string | null;
  nowPlaying: MusicNowPlaying | null;
  speakers: MusicSpeaker[];
  playlists: MusicPlaylist[];
}

const POLL_MS = 4_000;
const NOTE_MS = 6_000;
const NO_SPEAKERS = "No speakers are on. Open Spotify on a speaker or phone first.";
/** Problems that mean there's nothing to control at all; the tab just explains. */
const BLOCKING = new Set(["not_set_up", "not_connected", "reconnect"]);
/** One tile in the paged area: its smallest and largest height, and narrowest width (px). */
const TILE_PX = 80;
const TILE_MAX_PX = 104;
const TILE_MIN_W_PX = 300;
/** The gap between tiles, and the Previous / Next row with the gap above it (px). */
const GAP_PX = 12;
const PAGER_PX = 64 + 12;
/** Too short for a row and the Previous / Next row: the two buttons sit beside the one row instead (px across). */
const SIDE_PAGER_W_PX = 2 * (64 + 12);
/** The wall screen's frosted panels over the background photo (same as pages/Kiosk.tsx). */
const GLASS = "border border-white/40 bg-white/72 shadow-[0_8px_32px_-12px_rgb(0_0_0/0.35)] backdrop-blur-2xl dark:border-white/10 dark:bg-neutral-950/55";
/** Landscape screens with this much height put the full player beside the list instead of above it. */
const SIDE_BY_SIDE_MIN_W = 960;
const SIDE_BY_SIDE_MIN_H = 440;
/** Below this tab height, open Rooms takes the compact player's place too. */
const ROOMS_ALONE_MAX_H = 760;

/**
 * Somewhere music can play: Sonos rooms (one, or every room) or one Spotify
 * speaker. Sonos rooms come first, and a Spotify speaker that is a Sonos room
 * isn't listed twice.
 */
/** Where music plays: Sonos rooms, a Spotify speaker, or Echos (played through Alexa). */
interface Place { key: string; name: string; roomIds: string[] | null; deviceId: string | null; type: string; echoIds?: string[] }
interface EchoPlace { id: string; name: string; group: boolean }
const LAST_PLACE_KEY = "homehub.kiosk.music.lastPlace";

/** "Kitchen + 1" is Spotify's name for the Kitchen leading a Sonos group. */
function placeName(name: string): string {
  return name.replace(/\s*\+\s*\d+\s*$/, "").trim().toLowerCase();
}

function placesFrom(rooms: SonosRoom[], speakers: MusicSpeaker[], echos: EchoPlace[] = []): Place[] {
  const roomPlaces: Place[] = rooms.map(room => ({ key: `room:${room.id}`, name: room.name, roomIds: [room.id], deviceId: null, type: "speaker" }));
  // Everywhere first, so it's on the first page however many rooms there are.
  if (rooms.length > 1) roomPlaces.unshift({ key: "everywhere", name: "Everywhere", roomIds: rooms.map(room => room.id), deviceId: null, type: "speaker" });
  const roomNames = new Set(rooms.map(room => placeName(room.name)));
  const others = speakers
    .filter(speaker => !roomNames.has(placeName(speaker.name)))
    .map(speaker => ({ key: `speaker:${speaker.id}`, name: speaker.name, roomIds: null, deviceId: speaker.id, type: speaker.type }));
  // An Echo Spotify already lists plays through Spotify; the others through Alexa.
  const taken = new Set([...roomNames, ...others.map(place => placeName(place.name))]);
  const echoPlaces = echos
    .filter(echo => !taken.has(placeName(echo.name)))
    .map(echo => ({ key: `echo:${echo.id}`, name: echo.name, roomIds: null, deviceId: null, type: echo.group ? "echo-group" : "echo", echoIds: [echo.id] }));
  return [...roomPlaces, ...others, ...echoPlaces];
}

const ECHO_POLL_MS = 60_000;

/** The household's Echos, when Alexa is connected (names and ids only). */
function useEchos(): EchoPlace[] {
  const [echos, setEchos] = useState<EchoPlace[]>([]);
  useEffect(() => {
    let stopped = false;
    const load = async () => {
      try {
        const response = await fetch("/api/kiosk/alexa", { cache: "no-store" });
        const body = await response.json().catch(() => null) as { echos?: EchoPlace[] } | null;
        if (!stopped && response.ok && Array.isArray(body?.echos)) setEchos(body.echos);
      } catch {
        // Keep the last list; Alexa is a nice-to-have here.
      }
    };
    void load();
    const timer = window.setInterval(() => void load(), ECHO_POLL_MS);
    return () => { stopped = true; window.clearInterval(timer); };
  }, []);
  return echos;
}

function readLastPlace(): string | null {
  try { return window.localStorage.getItem(LAST_PLACE_KEY); } catch { return null; }
}

function rememberPlace(key: string): void {
  try { window.localStorage.setItem(LAST_PLACE_KEY, key); } catch { /* private mode: just don't remember */ }
}

function speakerIcon(type: string): LucideIcon {
  switch (type.toLowerCase()) {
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

function clockOf(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

function Panel({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return (
    <section className={`rounded-[1.75rem] p-5 ${GLASS} ${className}`}>
      {children}
    </section>
  );
}

function RoundButton({ label, onClick, disabled, big, children }: {
  label: string; onClick: () => void; disabled?: boolean; big?: boolean; children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      disabled={disabled}
      className={`flex shrink-0 items-center justify-center rounded-full transition-transform active:scale-95 disabled:opacity-35 ${big
        ? "h-24 w-24 bg-primary text-primary-foreground shadow-lg shadow-primary/30"
        : "h-[4.5rem] w-[4.5rem] border-2 border-border bg-background text-foreground active:bg-muted"}`}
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

/**
 * How much room the paged area's tiles have, measured as the screen resizes
 * (or the keyboard opens): the height left for tiles when there's no
 * Previous / Next row, and how many columns fit across.
 */
function useTileRoom() {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const gridRef = useRef<HTMLDivElement | null>(null);
  const [room, setRoom] = useState({ height: 3 * TILE_PX + 2 * GAP_PX, columns: 2 });
  const measure = useCallback(() => {
    const box = boxRef.current, panel = panelRef.current, grid = gridRef.current;
    if (!box || !panel || !grid) return;
    // Everything in the panel that isn't tiles (padding, title, message, pager).
    const chrome = panel.offsetHeight - grid.offsetHeight - (panel.dataset.pager === "1" ? PAGER_PX : 0);
    const height = Math.max(0, box.clientHeight - chrome);
    const across = grid.clientWidth - (panel.dataset.sidePager === "1" ? SIDE_PAGER_W_PX : 0);
    const columns = Math.min(3, Math.max(2, Math.floor((across + GAP_PX) / (TILE_MIN_W_PX + GAP_PX))));
    setRoom(current => (current.height === height && current.columns === columns ? current : { height, columns }));
  }, []);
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
  return { boxRef, panelRef, gridRef, ...room };
}

/** Whole rows of tiles that fit in a height. */
function rowsIn(height: number): number {
  return Math.max(0, Math.floor((height + GAP_PX) / (TILE_PX + GAP_PX)));
}

/** A tile in the paged area: a picture or icon, a name, a line under it. */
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
      className={`flex h-full w-full items-center gap-3 rounded-2xl border-2 p-2 pr-3 text-left disabled:opacity-60 ${selected ? "border-primary bg-primary/10" : "border-white/50 bg-white/55 active:bg-white/80 dark:border-white/10 dark:bg-white/5 dark:active:bg-white/10"}`}
    >
      <span className={`flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden bg-muted ${round ? "rounded-full" : "rounded-xl"}`}>
        {image
          ? <img src={image} alt="" className="h-full w-full object-cover" referrerPolicy="no-referrer" loading="lazy" />
          : <Icon className="h-7 w-7 text-foreground/75" />}
      </span>
      <span className="min-w-0 flex-1">
        <span className={`${detail ? "line-clamp-1" : "line-clamp-2"} text-lg font-bold leading-snug text-foreground`}>{title}</span>
        {detail && (
          <span className="flex items-center gap-1.5 text-base text-foreground/75">
            {badge && <span className="shrink-0 rounded bg-muted px-1.5 text-sm font-bold text-foreground">{badge}</span>}
            <span className="truncate">{detail}</span>
          </span>
        )}
      </span>
      {busy ? <Loader2 className="h-6 w-6 shrink-0 animate-spin text-primary" /> : selected ? <Check className="h-7 w-7 shrink-0 text-primary" /> : null}
    </button>
  );
}

/**
 * The area under the player: a title row, a page of tiles that always fits,
 * and big Previous / Next buttons. Never a scrolling list.
 */
function PagedArea<T>({ title, message, alert, items, render, keyOf, empty, extra, resetKey }: {
  title: React.ReactNode; message?: string | null; alert?: boolean; items: T[]; render: (item: T) => React.ReactNode;
  keyOf: (item: T) => string; empty: React.ReactNode; extra?: React.ReactNode; resetKey: string;
}) {
  const { boxRef, panelRef, gridRef, height, columns } = useTileRoom();
  // Everything fits on one page: no Previous / Next, and the panel is only as
  // tall as its tiles so the photo shows below. Otherwise the panel fills the
  // space and the rows stretch a little so no strip is left empty.
  const onePage = items.length <= rowsIn(height) * columns;
  // Room for one row but not for the Previous / Next row under it (a short
  // window, or the keyboard up): the buttons go beside that row instead, so
  // something always shows. It leaves the panel's height alone, so the
  // measured room doesn't flip back and forth.
  const sidePager = !onePage && rowsIn(height - PAGER_PX) === 0 && rowsIn(height) > 0;
  const rows = onePage ? Math.ceil(items.length / columns) : sidePager ? 1 : rowsIn(height - PAGER_PX);
  const perPage = rows * columns;
  const pages = onePage || perPage === 0 ? 1 : Math.ceil(items.length / perPage);
  const rowPx = onePage || rows === 0 || sidePager ? TILE_PX
    : Math.min(TILE_MAX_PX, Math.floor((height - PAGER_PX - GAP_PX * (rows - 1)) / rows));
  const [page, setPage] = useState(0);
  useEffect(() => { setPage(0); }, [resetKey]);
  const current = Math.min(page, pages - 1);
  const shown = items.slice(current * perPage, current * perPage + perPage);
  return (
    <div ref={boxRef} className="flex min-h-0 flex-1 flex-col">
    <section
      ref={panelRef}
      data-pager={pages > 1 && !sidePager ? "1" : "0"}
      data-side-pager={sidePager ? "1" : "0"}
      className={`flex flex-col overflow-hidden rounded-[1.75rem] p-5 ${GLASS} ${onePage ? "max-h-full" : "min-h-0 flex-1"}`}
    >
      {/* A title on its own is one line; only a button beside it (Close) needs the 48 px row. */}
      <div className={`mb-3 flex shrink-0 items-center gap-3 ${extra ? "min-h-12" : ""}`}>
        <div className="min-w-0 flex-1 text-base font-bold uppercase tracking-[0.12em] text-foreground/75">{title}</div>
        {sidePager && pages > 1 && (
          <span className="shrink-0 text-base font-semibold tabular-nums text-foreground/75">{current + 1} of {pages}</span>
        )}
        {extra}
      </div>
      {message && (
        <p role={alert ? "alert" : undefined} className={`mb-3 line-clamp-2 shrink-0 rounded-2xl px-4 py-2 text-lg font-semibold ${alert ? "bg-destructive/10 text-destructive dark:bg-red-500/20 dark:text-red-200" : "bg-muted/60 text-foreground/80"}`}>
          {message}
        </p>
      )}
      <div ref={gridRef} className={`min-h-0 overflow-hidden ${onePage ? "" : "flex-1"}`}>
        {items.length === 0 ? empty : rows === 0 ? (
          <p className="truncate text-base leading-7 text-foreground/75">Not enough room here. Close the keyboard or make the window taller.</p>
        ) : (
          <div className="flex" style={{ gap: GAP_PX }}>
            <ul
              className="grid min-w-0 flex-1"
              style={{ gap: GAP_PX, gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, gridAutoRows: rowPx }}
            >
              {shown.map(item => <li key={keyOf(item)} className="min-w-0">{render(item)}</li>)}
            </ul>
            {sidePager && pages > 1 && (
              <>
                <button
                  type="button"
                  onClick={() => setPage(current - 1)}
                  disabled={current === 0}
                  aria-label="Previous page"
                  style={{ height: rowPx }}
                  className="flex w-16 shrink-0 items-center justify-center rounded-2xl border-2 border-border active:bg-muted disabled:opacity-40"
                >
                  <ChevronLeft className="h-8 w-8" />
                </button>
                <button
                  type="button"
                  onClick={() => setPage(current + 1)}
                  disabled={current >= pages - 1}
                  aria-label="Next page"
                  style={{ height: rowPx }}
                  className="flex w-16 shrink-0 items-center justify-center rounded-2xl border-2 border-border active:bg-muted disabled:opacity-40"
                >
                  <ChevronRight className="h-8 w-8" />
                </button>
              </>
            )}
          </div>
        )}
      </div>
      {pages > 1 && !sidePager && (
      <div className="mt-3 flex shrink-0 items-center gap-3">
        <button
          type="button"
          onClick={() => setPage(current - 1)}
          disabled={current === 0}
          aria-label="Previous page"
          className="flex h-16 flex-1 items-center justify-center gap-2 rounded-2xl border-2 border-border text-xl font-bold active:bg-muted disabled:opacity-40"
        >
          <ChevronLeft className="h-7 w-7" /> Previous
        </button>
        <span className="w-28 text-center text-lg font-semibold tabular-nums text-foreground/75">
          {current + 1} of {pages}
        </span>
        <button
          type="button"
          onClick={() => setPage(current + 1)}
          disabled={current >= pages - 1}
          aria-label="Next page"
          className="flex h-16 flex-1 items-center justify-center gap-2 rounded-2xl border-2 border-border text-xl font-bold active:bg-muted disabled:opacity-40"
        >
          Next <ChevronRight className="h-7 w-7" />
        </button>
      </div>
      )}
    </section>
    </div>
  );
}

type ResultKind = "tracks" | "artists" | "albums" | "playlists";
const RESULT_KINDS: Array<{ id: ResultKind; label: string }> = [
  { id: "tracks", label: "Songs" }, { id: "artists", label: "Artists" }, { id: "albums", label: "Albums" }, { id: "playlists", label: "Playlists" },
];

export function MusicTab({ webPlayback }: { webPlayback?: WebPlayback | null } = {}) {
  const [state, setState] = useState<MusicState | null>(null);
  const [offline, setOffline] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [volume, setVolume] = useState<number | null>(null);
  const [pickingSpeaker, setPickingSpeaker] = useState(false);
  // Something chosen with nowhere obvious to play it: "Where should it play?"
  // roomsOnly: a Sonos Favorite can only play on Sonos rooms.
  const [placeFor, setPlaceFor] = useState<{ label: string; play: (place: Place) => Promise<boolean>; roomsOnly?: boolean } | null>(null);
  // Sonos rooms (where the music plays), when the household connected Sonos.
  const sonos = useSonosRooms();
  const echos = useEchos();
  const [showRooms, setShowRooms] = useState(false);
  const [resultKind, setResultKind] = useState<ResultKind>("tracks");
  const [playingResult, setPlayingResult] = useState<string | null>(null);
  const [playHereBusy, setPlayHereBusy] = useState(false);
  const draggingVolume = useRef(false);
  const searchInput = useRef<HTMLInputElement>(null);
  const search = useMusicSearch("/api/kiosk/music/search");
  const [searchFocused, setSearchFocused] = useState(false);
  const tabRef = useRef<HTMLDivElement | null>(null);
  const [tabHeight, setTabHeight] = useState(1000);
  const [tabWidth, setTabWidth] = useState(800);
  useLayoutEffect(() => {
    const element = tabRef.current;
    if (!element) return;
    const measure = () => { setTabHeight(element.clientHeight); setTabWidth(element.clientWidth); };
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

  useEffect(() => {
    if (!note) return;
    const timer = window.setTimeout(() => setNote(null), NOTE_MS);
    return () => window.clearTimeout(timer);
  }, [note]);

  // New results: show the first kind that has any.
  useEffect(() => {
    const results = search.results;
    if (!results) return;
    setResultKind(RESULT_KINDS.find(kind => results[kind.id].length > 0)?.id ?? "tracks");
  }, [search.results]);

  const send = useCallback(async (action: string, body: object = {}): Promise<boolean> => {
    setBusy(action);
    setNote(null);
    try {
      // Echos play through Alexa; everything else through Spotify.
      const response = await fetch(`/api/kiosk/${"echoIds" in body ? "alexa" : "music"}/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const answer = await response.json().catch(() => null) as { ok?: boolean; error?: string } | null;
      if (!response.ok || answer?.ok !== true) {
        setNote(answer?.error ?? "Spotify isn't available right now.");
        return false;
      }
      return true;
    } catch {
      setNote("No connection. Try again in a moment.");
      return false;
    } finally {
      setBusy(null);
      // Spotify takes a moment to reflect a change.
      window.setTimeout(() => void load(), 700);
    }
  }, [load]);

  const nowPlaying = state?.nowPlaying ?? null;
  const progress = useProgress(nowPlaying);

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
  const activeSpeaker = nowPlaying?.speaker ?? speakers.find(speaker => speaker.isActive) ?? null;
  // Spotify down or rate-limited: say so, and don't offer controls that can't work.
  const outage = state.problem !== null || offline;
  const canVolume = !outage && !!activeSpeaker?.supportsVolume && volume !== null;
  const playingHere = !!webPlayback?.deviceId && activeSpeaker?.id === webPlayback.deviceId;
  const searching = search.query.trim().length >= 2;
  const webMessage = webPlayback?.problem ? WEB_PLAYBACK_MESSAGES[webPlayback.problem] : null;
  const message = note ?? webMessage;

  const places = outage ? [] : placesFrom(sonos.available ? sonos.state?.rooms ?? [] : [], speakers, echos);
  const noPlaces = !outage && places.length === 0;
  const lastPlace = readLastPlace();

  /**
   * Where a chosen song or playlist plays, without asking when it's clear:
   * wherever Spotify is playing; else the Sonos rooms that are playing (Spotify
   * often lists no speakers while Sonos plays); else the place used last time;
   * else the only place there is. Null means ask.
   */
  const placeNow = (): Place | "current" | null => {
    if (activeSpeaker) return "current";
    const playing = sonos.available ? sonos.state?.groups.find(group => group.playback === "playing") : undefined;
    if (playing) return { key: "", name: playing.name, roomIds: playing.roomIds, deviceId: null, type: "speaker" };
    return places.find(place => place.key === lastPlace) ?? (places.length === 1 ? places[0] : null);
  };
  const at = (place: Place | "current") => (place === "current" ? {} : place.echoIds ? { echoIds: place.echoIds } : place.roomIds ? { roomIds: place.roomIds } : { deviceId: place.deviceId });
  const remember = (place: Place | "current") => { if (place !== "current" && place.key) rememberPlace(place.key); };

  /** Plays now if it's clear where, else asks with one list of places. */
  const playSomewhere = async (label: string, play: (place: Place | "current") => Promise<boolean>): Promise<boolean> => {
    if (places.length === 0 && !activeSpeaker) { setNote(NO_SPEAKERS); return false; }
    const place = placeNow();
    if (place) {
      const ok = await play(place);
      if (ok) remember(place);
      return ok;
    }
    setShowRooms(false);
    setPickingSpeaker(false);
    setPlaceFor({ label, play: async chosen => { const ok = await play(chosen); if (ok) remember(chosen); return ok; } });
    return false;
  };

  const playPlaylist = (playlist: MusicPlaylist) => playSomewhere(playlist.name, place => send("play", { playlistId: playlist.id, ...at(place) }));

  const playResult = async (result: MusicSearchResult) => {
    setPlayingResult(`${result.type}:${result.id}`);
    try {
      const played = () => {
        search.clear();
        searchInput.current?.blur(); // put the tablet's keyboard away
      };
      await playSomewhere(result.name, async place => {
        // The name lets the server play a Sonos Favorite of the same name when Spotify can't reach a room.
        const ok = await send("play-item", { type: result.type, id: result.id, name: result.name, ...at(place) });
        if (ok) played();
        return ok;
      });
    } finally {
      setPlayingResult(null);
    }
  };

  /**
   * A Sonos Favorite plays on Sonos rooms only: the rooms playing now, the
   * room Spotify is playing on, the last place if it was rooms, or the only
   * room; otherwise ask, listing just the rooms.
   */
  const roomPlaces = places.filter(place => place.roomIds);
  const roomsNow = (): Place | null => {
    const playing = sonos.available ? sonos.state?.groups.find(group => group.playback === "playing") : undefined;
    if (playing) return { key: "", name: playing.name, roomIds: playing.roomIds, deviceId: null, type: "speaker" };
    const activeRoom = activeSpeaker ? roomPlaces.find(place => place.key !== "everywhere" && placeName(place.name) === placeName(activeSpeaker.name)) : undefined;
    if (activeRoom) return activeRoom;
    return roomPlaces.find(place => place.key === lastPlace) ?? (roomPlaces.length === 1 ? roomPlaces[0] : null);
  };
  const playFavorite = async (favorite: SonosFavorite) => {
    const play = async (place: Place) => {
      if (!place.roomIds) return false;
      setBusy("favorite");
      setNote(null);
      const problem = await sonos.send("favorite", { roomIds: place.roomIds, kind: favorite.kind, id: favorite.id });
      setBusy(null);
      if (problem) { setNote(problem); return false; }
      remember(place);
      return true;
    };
    const place = roomsNow();
    if (place) { await play(place); return; }
    setShowRooms(false);
    setPickingSpeaker(false);
    setPlaceFor({ label: favorite.name, play, roomsOnly: true });
  };
  // With Sonos connected, the household's Sonos Favorites sit beside the Spotify playlists.
  const favorites = sonos.available ? sonos.state?.favorites ?? [] : [];
  const listItems: Array<{ spotify: MusicPlaylist } | { sonos: SonosFavorite }> = [
    ...favorites.map(item => ({ sonos: item })),
    ...state.playlists.map(item => ({ spotify: item })),
  ];

  /** "Play on this computer": only on a browser also signed in to HomeHub, through the signed-in player routes. */
  const playHere = async () => {
    if (!webPlayback) return;
    setPlayHereBusy(true);
    setNote(null);
    try {
      const deviceId = await webPlayback.start();
      if (!deviceId) return;
      const response = await fetch("/api/spotify/player/command/transfer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ deviceId }),
      });
      const answer = await response.json().catch(() => null) as { ok?: boolean; error?: string } | null;
      if (!response.ok || answer?.ok !== true) setNote(answer?.error ?? "Spotify isn't available right now.");
      else setPickingSpeaker(false);
    } catch {
      setNote("No connection. Try again in a moment.");
    } finally {
      setPlayHereBusy(false);
      window.setTimeout(() => void load(), 700);
    }
  };

  const togglePlay = () => {
    if (nowPlaying?.isPlaying) {
      setState(current => current && current.nowPlaying ? { ...current, nowPlaying: { ...current.nowPlaying, isPlaying: false } } : current);
      void send("pause");
    } else {
      // Nothing active: the same choice as a playlist (playing rooms, last place, or ask).
      if (!activeSpeaker) { void playSomewhere("music", place => send("play", at(place))); return; }
      setState(current => current && current.nowPlaying ? { ...current, nowPlaying: { ...current.nowPlaying, isPlaying: true } } : current);
      void send("play", { deviceId: null });
    }
  };

  const setVolumeTo = (percent: number) => {
    const clamped = Math.max(0, Math.min(100, Math.round(percent)));
    setVolume(clamped);
    void send("volume", { percent: clamped });
  };

  // ── the paged area: speakers, search results or playlists ──
  let area: React.ReactNode;
  const roomsOpen = showRooms && sonos.available && !searching && !placeFor;
  const choosingPlace = !!placeFor && !outage;
  if (placeFor && !outage) {
    area = (
      <PagedArea
        title="Where should it play?"
        message={message}
        alert
        resetKey="places"
        items={placeFor.roomsOnly ? roomPlaces : places}
        keyOf={place => place.key}
        extra={(
          <button type="button" onClick={() => setPlaceFor(null)} className="flex h-14 items-center gap-2 rounded-2xl bg-primary px-5 text-lg font-bold text-primary-foreground active:scale-95">
            <X className="h-6 w-6" /> Close
          </button>
        )}
        empty={<p className="px-2 py-3 text-xl text-foreground/75">Open Spotify on a speaker, TV or phone and it will show up here.</p>}
        render={place => (
          <Tile
            label={`Play ${placeFor.label} on ${place.name}`}
            Icon={place.roomIds || place.echoIds ? Speaker : speakerIcon(place.type)}
            title={place.name}
            detail={place.key === "everywhere" ? "Every Sonos room" : place.roomIds ? "Sonos" : place.type === "echo-group" ? "Alexa speaker group" : place.echoIds ? "Echo" : "Spotify"}
            selected={place.key === lastPlace}
            busy={busy !== null}
            disabled={busy !== null}
            onClick={async () => { if (await placeFor.play(place)) setPlaceFor(null); }}
          />
        )}
      />
    );
  } else if (roomsOpen) {
    area = (
      <SonosRooms
        sonos={sonos}
        onClose={() => setShowRooms(false)}
        onOtherSpeakers={outage ? undefined : () => { setShowRooms(false); setPickingSpeaker(true); }}
      />
    );
  } else if (pickingSpeaker && !outage) {
    const options: Array<MusicSpeaker | "here"> = webPlayback && !playingHere ? [...speakers, "here"] : speakers;
    area = (
      <PagedArea
        title="Choose a speaker"
        message={message}
        alert
        resetKey="speakers"
        items={options}
        keyOf={item => (item === "here" ? "here" : item.id)}
        extra={(
          <button type="button" onClick={() => setPickingSpeaker(false)} className="flex h-14 items-center gap-2 rounded-2xl bg-primary px-5 text-lg font-bold text-primary-foreground active:scale-95">
            <X className="h-6 w-6" /> Close
          </button>
        )}
        empty={<p className="px-2 py-3 text-xl text-foreground/75">Open Spotify on a speaker, TV or phone and it will show up here.</p>}
        render={item => {
          if (item === "here") {
            return (
              <Tile
                label="Play on this computer"
                Icon={Laptop}
                title="This computer"
                detail={`Shows in Spotify as "${DEVICE_NAME}"`}
                busy={playHereBusy || webPlayback?.status === "starting"}
                disabled={busy !== null || playHereBusy}
                onClick={() => void playHere()}
              />
            );
          }
          const current = item.id === activeSpeaker?.id;
          return (
            <Tile
              label={current ? `${item.name}, playing now` : `Play on ${item.name}`}
              Icon={speakerIcon(item.type)}
              title={item.name}
              selected={current}
              busy={busy === "transfer"}
              disabled={busy !== null}
              onClick={async () => {
                if (current) { setPickingSpeaker(false); return; }
                if (await send("transfer", { deviceId: item.id })) setPickingSpeaker(false);
              }}
            />
          );
        }}
      />
    );
  } else if (searching && !outage) {
    const results = search.results;
    const items = results ? results[resultKind] : [];
    const hidden = hiddenExplicitNote(results, search.allowExplicit);
    area = (
      <PagedArea
        title={!results || search.empty ? <span className="flex items-center gap-2"><Search className="h-5 w-5" /> Search</span> : (
          <span className="flex gap-2 normal-case tracking-normal" role="tablist" aria-label="Kind of result">
            {RESULT_KINDS.map(kind => {
              const count = results?.[kind.id].length ?? 0;
              return (
                <button
                  key={kind.id}
                  type="button"
                  role="tab"
                  aria-selected={resultKind === kind.id}
                  disabled={count === 0}
                  onClick={() => setResultKind(kind.id)}
                  className={`h-14 rounded-2xl px-4 text-lg font-bold disabled:opacity-35 ${resultKind === kind.id ? "bg-primary text-primary-foreground" : "bg-muted/60 text-foreground active:bg-muted"}`}
                >
                  {kind.label}
                </button>
              );
            })}
          </span>
        )}
        message={message ?? search.message ?? (search.empty && !search.loading ? `Nothing found for "${search.query.trim()}".${hidden ? " Explicit songs are hidden." : ""}` : hidden)}
        alert={!!(message ?? search.message)}
        resetKey={`${search.query}|${resultKind}`}
        items={items}
        keyOf={item => `${item.type}:${item.id}`}
        empty={search.loading
          ? <Loader2 className="m-4 h-8 w-8 animate-spin text-foreground/60" />
          : search.message ? (
            <button type="button" onClick={search.search} className="flex h-16 items-center gap-3 rounded-2xl bg-primary px-6 text-xl font-bold text-primary-foreground active:scale-95">
              <Search className="h-6 w-6" /> Try again
            </button>
          ) : null}
        render={item => (
          <Tile
            label={`Play ${resultKindLabel(item.type).toLowerCase()} ${item.name}${item.type === "track" || item.type === "album" ? ` by ${item.subtitle}` : ""}`}
            Icon={resultIcon(item.type)}
            image={item.imageUrl}
            round={item.type === "artist"}
            title={item.name}
            detail={item.type === "artist" ? "Artist" : item.subtitle.replace(/^Playlist · /, "") || resultKindLabel(item.type)}
            badge={item.explicit ? "E" : undefined}
            busy={playingResult === `${item.type}:${item.id}`}
            disabled={busy !== null || playingResult !== null}
            onClick={() => void playResult(item)}
          />
        )}
      />
    );
  } else {
    area = (
      <PagedArea
        title={<span className="flex items-center gap-2"><ListMusic className="h-5 w-5" /> Playlists</span>}
        message={message}
        alert
        resetKey="playlists"
        items={listItems}
        keyOf={item => ("sonos" in item ? `sonos:${item.sonos.kind}:${item.sonos.id}` : item.spotify.id)}
        empty={<p className="px-2 py-3 text-xl text-foreground/75">{outage ? "Playlists will be back when Spotify is." : "No playlists yet."}</p>}
        render={item => "sonos" in item ? (
          <Tile
            label={`Play ${item.sonos.name}, a Sonos Favorite`}
            Icon={item.sonos.kind === "playlist" ? ListMusic : Speaker}
            image={item.sonos.imageUrl}
            title={item.sonos.name}
            detail={item.sonos.kind === "playlist" ? "Sonos playlist" : item.sonos.source ? `Sonos Favorite · ${item.sonos.source}` : "Sonos Favorite"}
            busy={busy === "favorite"}
            disabled={busy !== null}
            onClick={() => void playFavorite(item.sonos)}
          />
        ) : ((playlist: MusicPlaylist) => (
          <Tile
            label={`Play ${playlist.name}`}
            Icon={ListMusic}
            image={playlist.imageUrl}
            title={playlist.name}
            detail={playlist.trackCount !== null ? `${playlist.trackCount} songs` : undefined}
            busy={busy === "play"}
            disabled={outage || busy !== null}
            onClick={() => void playPlaylist(playlist)}
          />
        ))(item.spotify)}
      />
    );
  }

  // Landscape screens with the height for it (laptops, monitors, a sideways
  // tablet) put the full player on the left and the search and list on the
  // right. Otherwise everything stacks, and when someone is searching (or the
  // keyboard is up, or the screen is short) the player shrinks to one strip so
  // results get the room. Nothing ever scrolls. The same elements are kept in
  // both layouts, so the search box never loses focus when the keyboard opens.
  const sideBySide = tabWidth >= SIDE_BY_SIDE_MIN_W && tabWidth > tabHeight * 1.2 && tabHeight >= SIDE_BY_SIDE_MIN_H;
  const compact = !sideBySide && (searching || searchFocused || pickingSpeaker || roomsOpen || choosingPlace || tabHeight < 900);
  // On a short screen the Rooms view needs the player's strip too; it shows the
  // same music with its own play button and Close.
  // Search results need it just as much: on a short window (or with the
  // tablet's keyboard up) the strip left no room for a single result.
  const hidePlayer = (roomsOpen || searching || choosingPlace) && !sideBySide && tabHeight < ROOMS_ALONE_MAX_H;
  /** The speaker button opens Rooms when Sonos is connected, else Spotify's speaker list. */
  const openSpeakers = () => {
    setPlaceFor(null);
    if (sonos.available) { setPickingSpeaker(false); setShowRooms(open => !open); search.clear(); return; }
    setPickingSpeaker(open => !open);
  };
  const speakersOpen = sonos.available ? roomsOpen : pickingSpeaker && !outage;
  const searchSpot = sideBySide ? "col-start-2 row-start-1" : "";
  const playerSpot = sideBySide ? "col-start-1 row-span-2 row-start-1 self-start" : "";
  const SpeakerIcon = playingHere ? Laptop : speakerIcon(activeSpeaker?.type ?? "speaker");

  return (
    <div
      ref={tabRef}
      className={sideBySide
        ? "grid h-full min-h-0 grid-cols-[clamp(22rem,38%,32rem)_minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)] gap-3"
        : "flex h-full min-h-0 flex-col gap-3"}
    >
      {outage ? (
        <p className={`shrink-0 rounded-2xl bg-amber-100 px-5 py-3 text-xl font-semibold text-amber-900 dark:bg-amber-500/20 dark:text-amber-200 ${searchSpot}`}>
          {offline ? "Spotify isn't available right now." : state.message}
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
            onChange={event => { search.setQuery(event.target.value); setPickingSpeaker(false); setShowRooms(false); setPlaceFor(null); }}
            onFocus={() => setSearchFocused(true)}
            onBlur={() => setSearchFocused(false)}
            placeholder="Search songs, artists, albums"
            aria-label="Search Spotify"
            className="h-16 min-w-0 flex-1 bg-transparent text-2xl font-semibold text-foreground outline-none placeholder:text-foreground/60 [&::-webkit-search-cancel-button]:hidden"
          />
          {search.loading && <Loader2 className="h-7 w-7 shrink-0 animate-spin text-foreground/75" />}
          {search.query && !search.loading && (
            <button type="button" aria-label="Clear search" onClick={() => { search.clear(); searchInput.current?.blur(); }} className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full active:bg-muted">
              <X className="h-7 w-7" />
            </button>
          )}
        </form>
      )}

      {hidePlayer ? null : compact ? (
        <Panel className={`shrink-0 !p-3 ${playerSpot}`}>
          <div className="flex items-center gap-4">
            <div className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-2xl bg-muted">
              {nowPlaying?.imageUrl
                ? <img src={nowPlaying.imageUrl} alt="" className="h-full w-full object-cover" referrerPolicy="no-referrer" />
                : <Music className="h-8 w-8 text-foreground/60" />}
            </div>
            <div className="min-w-0 flex-1">
              <p className="truncate text-xl font-bold text-foreground">{nowPlaying ? nowPlaying.title : outage ? "Can't see what's playing" : "Nothing playing"}</p>
              <p className="truncate text-lg text-foreground/75">
                {playingHere ? "On this computer" : activeSpeaker ? `On ${activeSpeaker.name}` : nowPlaying?.subtitle ?? ""}
              </p>
            </div>
            <button
              type="button"
              onClick={openSpeakers}
              disabled={outage && !sonos.available}
              aria-expanded={speakersOpen}
              aria-label={sonos.available ? "Rooms" : "Choose a speaker"}
              className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full border-2 border-foreground/20 active:bg-muted disabled:opacity-40"
            >
              <SpeakerIcon className="h-7 w-7" />
            </button>
            <button
              type="button"
              aria-label={nowPlaying?.isPlaying ? "Pause" : "Play"}
              onClick={togglePlay}
              disabled={outage || noPlaces || busy !== null}
              className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-md active:scale-95 disabled:opacity-40"
            >
              {busy === "play" || busy === "pause"
                ? <Loader2 className="h-8 w-8 animate-spin" />
                : nowPlaying?.isPlaying ? <Pause className="h-8 w-8" fill="currentColor" /> : <Play className="ml-1 h-8 w-8" fill="currentColor" />}
            </button>
          </div>
        </Panel>
      ) : (
      <Panel className={`shrink-0 ${playerSpot}`}>
        <div className="flex items-center gap-5">
          <div className="flex h-28 w-28 shrink-0 items-center justify-center overflow-hidden rounded-3xl bg-muted shadow-md">
            {nowPlaying?.imageUrl
              ? <img src={nowPlaying.imageUrl} alt="" className="h-full w-full object-cover" referrerPolicy="no-referrer" />
              : <Music className="h-12 w-12 text-foreground/75" />}
          </div>
          <div className="min-w-0 flex-1">
            <p className="line-clamp-1 font-serif text-3xl font-bold leading-tight text-foreground">
              {nowPlaying ? nowPlaying.title : outage ? "Can't see what's playing" : "Nothing playing"}
            </p>
            <p className="mt-1 truncate text-xl font-semibold text-foreground/75">
              {nowPlaying ? nowPlaying.subtitle : outage ? "Try again in a moment." : noPlaces ? "Open Spotify on a speaker or phone first." : "Search, or pick a playlist below."}
            </p>
            {nowPlaying?.durationMs && progress !== null ? (
              <div className="mt-3">
                <div className="h-2.5 overflow-hidden rounded-full bg-muted">
                  <div className="h-full rounded-full bg-primary" style={{ width: `${Math.min(100, (progress / nowPlaying.durationMs) * 100)}%` }} />
                </div>
                <div className="mt-1 flex justify-between text-base font-semibold tabular-nums text-foreground/75">
                  <span>{clockOf(progress)}</span><span>{clockOf(nowPlaying.durationMs)}</span>
                </div>
              </div>
            ) : null}
          </div>
        </div>

        <div className="mt-4 flex items-center justify-center gap-8">
          <RoundButton label="Previous song" onClick={() => void send("previous")} disabled={outage || !nowPlaying || busy !== null}>
            <SkipBack className="h-8 w-8" />
          </RoundButton>
          <RoundButton
            big
            label={nowPlaying?.isPlaying ? "Pause" : "Play"}
            onClick={togglePlay}
            disabled={outage || noPlaces || busy !== null}
          >
            {busy === "play" || busy === "pause"
              ? <Loader2 className="h-11 w-11 animate-spin" />
              : nowPlaying?.isPlaying ? <Pause className="h-11 w-11" fill="currentColor" /> : <Play className="ml-1.5 h-11 w-11" fill="currentColor" />}
          </RoundButton>
          <RoundButton label="Next song" onClick={() => void send("next")} disabled={outage || !nowPlaying || !nowPlaying.canSkip || busy !== null}>
            <SkipForward className="h-8 w-8" />
          </RoundButton>
        </div>

        {canVolume && (
          <div className="mt-4 flex items-center gap-4">
            <button type="button" aria-label="Quieter" onClick={() => setVolumeTo((volume ?? 0) - 10)} className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full border-2 border-border active:bg-muted">
              <Volume1 className="h-7 w-7" />
            </button>
            <input
              type="range"
              min={0}
              max={100}
              step={1}
              value={volume ?? 0}
              aria-label="Volume"
              onPointerDown={() => { draggingVolume.current = true; }}
              onChange={event => setVolume(Number(event.target.value))}
              onPointerUp={event => { draggingVolume.current = false; setVolumeTo(Number((event.target as HTMLInputElement).value)); }}
              onKeyUp={event => setVolumeTo(Number((event.target as HTMLInputElement).value))}
              style={{ background: `linear-gradient(to right, hsl(var(--primary)) ${volume ?? 0}%, hsl(var(--muted)) ${volume ?? 0}%)` }}
              className="h-3 flex-1 cursor-pointer appearance-none rounded-full [&::-moz-range-thumb]:h-9 [&::-moz-range-thumb]:w-9 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-4 [&::-moz-range-thumb]:border-card [&::-moz-range-thumb]:bg-primary [&::-webkit-slider-thumb]:h-9 [&::-webkit-slider-thumb]:w-9 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border-4 [&::-webkit-slider-thumb]:border-card [&::-webkit-slider-thumb]:bg-primary [&::-webkit-slider-thumb]:shadow-md"
            />
            <button type="button" aria-label="Louder" onClick={() => setVolumeTo((volume ?? 0) + 10)} className="flex h-14 w-14 shrink-0 items-center justify-center rounded-full border-2 border-border active:bg-muted">
              <Volume2 className="h-7 w-7" />
            </button>
            <span className="w-12 text-right text-xl font-bold tabular-nums text-foreground/75">{volume}</span>
          </div>
        )}

        <button
          type="button"
          onClick={openSpeakers}
          disabled={outage && !sonos.available}
          aria-expanded={speakersOpen}
          className="mt-4 flex min-h-14 w-full items-center gap-3 rounded-2xl bg-muted/60 px-5 text-left text-xl font-semibold active:bg-muted disabled:opacity-60"
        >
          <SpeakerIcon className="h-7 w-7 shrink-0 text-primary" />
          <span className="flex-1 truncate">
            {outage ? "Can't reach Spotify right now"
              : playingHere ? <>Playing on <strong>this computer</strong></>
              : activeSpeaker ? <>Playing on <strong>{activeSpeaker.name}</strong></>
              : speakers.length ? "Choose a speaker" : "No speakers are on"}
          </span>
          {(!outage || sonos.available) && (
            <span className="rounded-xl bg-primary px-4 py-2 text-base font-bold text-primary-foreground">
              {speakersOpen ? "Close" : sonos.available ? "Rooms" : "Change"}
            </span>
          )}
        </button>
      </Panel>
      )}

      <div className={`flex min-h-0 flex-col ${sideBySide ? "col-start-2 row-start-2" : "flex-1"}`}>{area}</div>
    </div>
  );
}
