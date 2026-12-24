import { FitText } from "./KioskFitText";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Cast, ChevronLeft, ChevronRight, Loader2, Minus, Music, Pause, Play, Plus, Repeat2, SkipForward, Speaker, Waves, X } from "lucide-react";
import { heldGroups, holdPlayback } from "@/components/kiosk/musicHold";

// The wall screen's Rooms: where the music plays, through the household's
// Sonos system. Spotify picks what plays (the rest of the Music tab); this
// picks which rooms play it together. Talks only to /api/kiosk/sonos*; the
// server holds the Sonos login. Anything going wrong stays inside this view.
//
// Nothing on the wall screen scrolls: the rooms are tiles of a fixed height,
// a page at a time, sized to however much room the screen has.

export interface SonosRoom { id: string; name: string; groupId: string }
/** `progressMs` / `durationMs`: how far into the track, when Sonos or the wall screen app's relay says. */
export interface SonosNowPlaying { title: string; subtitle: string; imageUrl: string | null; source: string | null; progressMs?: number | null; durationMs?: number | null }
/** Shuffle and repeat for what plays (a Sonos group's, or Spotify's). */
export interface PlayModes { shuffle: boolean; repeat: "off" | "all" | "one" }
export interface SonosGroup {
  id: string; name: string; coordinatorId: string; roomIds: string[];
  playback: "playing" | "paused" | "idle"; volume: number | null; nowPlaying: SonosNowPlaying | null;
  playModes?: PlayModes | null;
}
/** Saved in the Sonos app: a room plays these by itself, without Spotify Connect. */
export interface SonosFavorite { id: string; name: string; kind: "favorite" | "playlist"; source: string | null; imageUrl: string | null }
export interface SonosState { problem: string | null; message: string | null; rooms: SonosRoom[]; groups: SonosGroup[]; favorites?: SonosFavorite[]; lastRoomIds?: string[] }

const POLL_MS = 4_000;
const NOTE_MS = 6_000;
const VOLUME_STEP = 5;
/** Problems that mean there's no Sonos to control at all. */
const BLOCKING = new Set(["not_set_up", "not_connected", "reconnect", "no_household"]);
const TILE_PX = 76;
const TILE_MAX_PX = 96;
const TILE_MIN_W_PX = 240;
const GAP_PX = 12;
const PAGER_PX = 64 + 12;
/** Back / Next beside the tiles, when there's no height for them below. */
const SIDE_PAGER_W_PX = 64;
/** Below this width (inside the panel) the playing strip takes two lines, so the title stays readable. */
const STRIP_ONE_LINE_MIN_W = 700;
/** Short, wide panels put the Rooms header's buttons on the playing strip, so the rooms get its row. */
const MERGE_MAX_H = 520;
const MERGE_MIN_W = 1000;
/** The wall screen's frosted panels over the background photo (same as pages/Kiosk.tsx). */
/** A square 56 px button with a visible edge on the glass. */
const SQUARE = "flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl border-2 border-border active:bg-muted disabled:opacity-40";
const GLASS = "border border-white/40 bg-white/72 shadow-[0_8px_32px_-12px_rgb(0_0_0/0.35)] backdrop-blur-2xl dark:border-white/10 dark:bg-neutral-950/55";

/**
 * Sonos rooms for the Music tab. `available` is true once Sonos answers with
 * rooms, so the tab only offers Rooms in a house that has them.
 */
export function useSonosRooms(enabled = true) {
  const [state, setState] = useState<SonosState | null>(null);
  const [offline, setOffline] = useState(false);

  // Switched off (the gym screen's Music tab, whose room is fixed; Home's tile while hidden): never asks Sonos.
  const load = useCallback(async () => {
    if (!enabled) return;
    try {
      const response = await fetch("/api/kiosk/sonos", { cache: "no-store" });
      if (!response.ok) throw new Error(String(response.status));
      const answer = await response.json() as SonosState;
      // A Pause or Play just confirmed stays shown, even if this answer left before it (./musicHold.ts).
      setState({ ...answer, groups: heldGroups(answer.groups ?? []) });
      setOffline(false);
    } catch {
      setOffline(true);
    }
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;
    void load();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [enabled, load]);

  /** Sends one command; resolves to null when it worked, else what to tell the family. */
  const send = useCallback(async (action: string, body: object = {}): Promise<string | null> => {
    if (!enabled) return "Sonos isn't available here.";
    try {
      const response = await fetch(`/api/kiosk/sonos/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const answer = await response.json().catch(() => null) as { ok?: boolean; error?: string } | null;
      return response.ok && answer?.ok === true ? null : answer?.error ?? "Sonos isn't available right now.";
    } catch {
      return "No connection. Try again in a moment.";
    } finally {
      // Sonos takes a moment to regroup.
      window.setTimeout(() => void load(), 600);
    }
  }, [enabled, load]);

  const available = !!state && !(state.problem && BLOCKING.has(state.problem)) && state.rooms.length > 0;
  return { state, offline, available, setState, send, reload: load };
}

export type SonosRoomsApi = ReturnType<typeof useSonosRooms>;

/**
 * How much room the tiles have. `box` is all the space the view may use;
 * the glass panel inside it is only as tall as its tiles when they fit on one
 * page (so the photo shows below), so the tiles' room is the box minus
 * everything in the panel that isn't tiles. Same approach as the Music tab's
 * PagedArea.
 */
function useRoomsLayout() {
  const boxRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLElement | null>(null);
  const gridRef = useRef<HTMLDivElement | null>(null);
  const [room, setRoom] = useState({ height: 0, boxHeight: 0, width: 0 });
  const measure = useCallback(() => {
    const box = boxRef.current, panel = panelRef.current, grid = gridRef.current;
    if (!box || !panel) return;
    const pager = panel.dataset.pager === "1" ? PAGER_PX : 0;
    const chrome = grid ? panel.offsetHeight - grid.offsetHeight - pager : panel.offsetHeight;
    const next = {
      height: Math.max(0, box.clientHeight - chrome),
      boxHeight: box.clientHeight,
      // The panel's padding (p-5 each side) isn't tile room.
      width: Math.max(0, box.clientWidth - 40),
    };
    setRoom(current => (current.height === next.height && current.boxHeight === next.boxHeight && current.width === next.width ? current : next));
  }, []);
  // After every render too (a message line appearing changes the room), before it's painted.
  useLayoutEffect(measure);
  useLayoutEffect(() => {
    const box = boxRef.current, panel = panelRef.current;
    if (!box || !panel) return;
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    observer.observe(panel);
    return () => observer.disconnect();
  });
  return { boxRef, panelRef, gridRef, ...room, columns: columnsIn(room.width) };
}

/** Columns of tiles that fit a width, one to four. */
function columnsIn(width: number): number {
  return Math.max(1, Math.min(4, Math.floor((width + GAP_PX) / (TILE_MIN_W_PX + GAP_PX))));
}

function rowsIn(height: number): number {
  return Math.max(0, Math.floor((height + GAP_PX) / (TILE_PX + GAP_PX)));
}

function playingGroups(state: SonosState): SonosGroup[] {
  const order = { playing: 0, paused: 1, idle: 2 } as const;
  return state.groups.filter(group => group.playback !== "idle" || group.nowPlaying).sort((a, b) => order[a.playback] - order[b.playback]);
}

function groupLabel(group: SonosGroup, rooms: SonosRoom[]): string {
  const names = group.roomIds.map(id => rooms.find(room => room.id === id)?.name).filter(Boolean) as string[];
  if (names.length <= 2) return names.join(" and ");
  return `${names[0]} + ${names.length - 1} more`;
}

/** The Rooms view: what's playing where, each room's "playing here" switch, group volume, Everywhere. */
export function SonosRooms({ sonos, onClose, onOtherSpeakers }: {
  sonos: SonosRoomsApi; onClose?: () => void;
  /** Spotify's own speaker list (phones, TVs), for music that isn't on Sonos. */
  onOtherSpeakers?: () => void;
}) {
  const { state, offline, setState, send } = sonos;
  const [focusId, setFocusId] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [page, setPage] = useState(0);
  const grid = useRoomsLayout();

  useEffect(() => {
    if (!note) return;
    const timer = window.setTimeout(() => setNote(null), NOTE_MS);
    return () => window.clearTimeout(timer);
  }, [note]);

  const run = async (key: string, action: string, body: object = {}) => {
    setBusy(key);
    setNote(null);
    const problem = await send(action, body);
    if (problem) setNote(problem);
    setBusy(null);
  };

  if (!state) {
    return (
      <div ref={grid.boxRef} className="flex min-h-0 flex-1 flex-col">
        <section ref={grid.panelRef} className={`rounded-[1.75rem] p-5 ${GLASS}`}>
          {offline ? <p className="text-xl text-foreground/75">Sonos isn't available right now.</p> : <Loader2 className="h-8 w-8 animate-spin text-foreground/75" />}
        </section>
      </div>
    );
  }

  const active = playingGroups(state);
  // The group the switches and volume act on: the one picked, else whatever is playing.
  // Group ids change on every regroup, so follow the picked group by its coordinator.
  const focus = active.find(group => group.coordinatorId === focusId) ?? active[0] ?? null;
  const blocked = !!state.problem && BLOCKING.has(state.problem);
  const message = note ?? (state.problem && !blocked ? state.message : null) ?? (offline ? "No connection. Showing the last rooms we saw." : null);

  // Everything fits on one page: no Back / Next, and the panel is only as tall
  // as its tiles. Otherwise the panel fills the space, a page at a time.
  // On short screens Back / Next go either side of the tiles instead of below
  // them, whenever that shows more rooms a page.
  const onePage = state.rooms.length <= rowsIn(grid.height) * grid.columns;
  const sideColumns = columnsIn(grid.width - 2 * (SIDE_PAGER_W_PX + GAP_PX));
  const inlinePager = !onePage && rowsIn(grid.height) * sideColumns > rowsIn(grid.height - PAGER_PX) * grid.columns;
  const columns = inlinePager ? sideColumns : grid.columns;
  const rows = onePage ? Math.ceil(state.rooms.length / columns) : rowsIn(inlinePager ? grid.height : grid.height - PAGER_PX);
  const perPage = rows * columns;
  // On a page of a longer list the rows stretch a little so no strip is left empty.
  const tileRoom = inlinePager ? grid.height : grid.height - PAGER_PX;
  const rowPx = onePage || rows === 0 ? TILE_PX : Math.min(TILE_MAX_PX, Math.floor((tileRoom - GAP_PX * (rows - 1)) / rows));
  const pages = onePage || perPage === 0 ? 1 : Math.ceil(state.rooms.length / perPage);
  const current = Math.min(page, pages - 1);
  const shown = state.rooms.slice(current * perPage, current * perPage + perPage);
  const tooSmall = grid.boxHeight > 0 && rows === 0;
  const twoLineStrip = grid.width < STRIP_ONE_LINE_MIN_W;
  const merged = !!focus && !blocked && grid.width >= MERGE_MIN_W && grid.boxHeight < MERGE_MAX_H;

  const toggleRoom = (room: SonosRoom) => {
    const on = !!focus && focus.roomIds.includes(room.id);
    if (on) { void run(room.id, "remove", { roomId: room.id }); return; }
    // Nothing playing anywhere yet: start the household's Spotify in this room.
    if (!focus) { void run(room.id, "spotify", { roomId: room.id }); return; }
    void run(room.id, "add", { roomId: room.id, toRoomId: focus.coordinatorId });
  };

  const changeVolume = (group: SonosGroup, delta: number) => {
    if (group.volume === null) return;
    const percent = Math.max(0, Math.min(100, group.volume + delta));
    setState(prev => prev && { ...prev, groups: prev.groups.map(g => (g.id === group.id ? { ...g, volume: percent } : g)) });
    void run("volume", "volume", { roomId: group.coordinatorId, percent });
  };

  /** Shows paused or playing once the server says it worked, and keeps it a few seconds (./musicHold.ts). */
  const togglePlay = async (group: SonosGroup) => {
    const playing = group.playback === "playing";
    setBusy("play");
    setNote(null);
    const problem = await send(playing ? "pause" : "play", { roomId: group.coordinatorId });
    if (problem) setNote(problem);
    else {
      holdPlayback({ playing: !playing, roomIds: group.roomIds, spotify: false });
      setState(prev => prev && { ...prev, groups: heldGroups(prev.groups) });
    }
    setBusy(null);
  };

  const everywhereDone = !!focus && focus.roomIds.length === state.rooms.length;
  const nextFocus = active.length > 1 && focus ? active[(active.indexOf(focus) + 1) % active.length] : null;

  const headerButtons = (
    <>
      {!blocked && (
        <button
          type="button"
          onClick={() => void run("everywhere", "everywhere", focus ? { roomId: focus.coordinatorId } : {})}
          disabled={busy !== null || !focus || everywhereDone}
          className="flex h-14 shrink-0 items-center gap-2 rounded-2xl bg-primary px-5 text-lg font-bold text-primary-foreground active:scale-95 disabled:opacity-40"
        >
          {busy === "everywhere" ? <Loader2 className="h-6 w-6 animate-spin" /> : <Waves className="h-6 w-6" />}
          Everywhere
        </button>
      )}
      {onOtherSpeakers && (
        <button type="button" onClick={onOtherSpeakers} aria-label="Other speakers: phones, TVs, computers" className={SQUARE}>
          <Cast className="h-6 w-6" />
        </button>
      )}
      {onClose && (
        <button type="button" onClick={onClose} aria-label="Close rooms" className={SQUARE}>
          <X className="h-6 w-6" />
        </button>
      )}
    </>
  );

  // The focused group: art and title, play/pause, then (on its own line when
  // the panel is narrow) next, volume and the switch-group button.
  const groupControls = focus && (
    <>
      <button
        type="button"
        aria-label="Next song"
        onClick={() => void run("next", "next", { roomId: focus.coordinatorId })}
        disabled={busy !== null}
        className={SQUARE.replace("rounded-2xl", "rounded-full")}
      >
        <SkipForward className="h-6 w-6" />
      </button>
      {focus.volume !== null && (
        <span className="flex shrink-0 items-center gap-1">
          <button type="button" aria-label="Quieter" onClick={() => changeVolume(focus, -VOLUME_STEP)} disabled={focus.volume <= 0} className={SQUARE}>
            <Minus className="h-6 w-6" />
          </button>
          <span className="w-12 text-center text-lg font-bold tabular-nums" aria-label={`Volume ${focus.volume}`}>{focus.volume}</span>
          <button type="button" aria-label="Louder" onClick={() => changeVolume(focus, VOLUME_STEP)} disabled={focus.volume >= 100} className={SQUARE}>
            <Plus className="h-6 w-6" />
          </button>
        </span>
      )}
      {nextFocus && (
        <button type="button" aria-label={`Show ${groupLabel(nextFocus, state.rooms)}`} onClick={() => setFocusId(nextFocus.coordinatorId)} className={SQUARE}>
          <Repeat2 className="h-6 w-6" />
        </button>
      )}
    </>
  );

  const strip = focus && (
    <div className="mb-3 shrink-0 rounded-2xl bg-white/55 p-2 dark:bg-white/5" data-testid="sonos-group">
      <div className="flex h-[4.5rem] items-center gap-3">
        <span className="flex h-[4.5rem] w-[4.5rem] shrink-0 items-center justify-center overflow-hidden rounded-xl bg-muted">
          {focus.nowPlaying?.imageUrl
            ? <img src={focus.nowPlaying.imageUrl} alt="" className="h-full w-full object-cover" referrerPolicy="no-referrer" />
            : <Music className="h-8 w-8 text-foreground/75" />}
        </span>
        <span className="min-w-[10rem] flex-1">
          <FitText className="text-lg font-bold leading-snug" min={0.75}>{focus.nowPlaying?.title ?? "Paused"}</FitText>
          <FitText className="text-base text-foreground/75" min={0.75}>{groupLabel(focus, state.rooms)}</FitText>
        </span>
        <button
          type="button"
          aria-label={focus.playback === "playing" ? "Pause" : "Play"}
          onClick={() => void togglePlay(focus)}
          disabled={busy === "play"}
          className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground active:scale-95 disabled:opacity-50"
        >
          {focus.playback === "playing" ? <Pause className="h-8 w-8" /> : <Play className="ml-1 h-8 w-8" />}
        </button>
        {!twoLineStrip && groupControls}
        {merged && <span className="ml-1 flex shrink-0 items-center gap-3 border-l-2 border-foreground/10 pl-4">{headerButtons}</span>}
      </div>
      {twoLineStrip && <div className="mt-2 flex h-14 items-center justify-center gap-3">{groupControls}</div>}
    </div>
  );

  return (
    <div ref={grid.boxRef} className="flex min-h-0 flex-1 flex-col">
    <section
      ref={grid.panelRef}
      data-pager={pages > 1 && !inlinePager ? "1" : "0"}
      className={`flex flex-col overflow-hidden rounded-[1.75rem] p-5 ${GLASS} ${onePage && !blocked ? "max-h-full" : "min-h-0 flex-1"}`}
      data-testid="sonos-rooms"
    >
      {!merged && (
        <div className="mb-3 flex min-h-14 shrink-0 items-center gap-3">
          <span className="flex min-w-0 flex-1 items-center gap-2 text-base font-bold uppercase tracking-[0.12em] text-foreground/75">
            <Speaker className="h-5 w-5 shrink-0" /> <span>Rooms</span>
          </span>
          {headerButtons}
        </div>
      )}

      {message && (
        <p role="alert" className="mb-3 shrink-0 break-words rounded-2xl bg-destructive/10 px-4 py-2 text-lg font-semibold text-destructive dark:bg-red-500/20 dark:text-red-200">
          {message}
        </p>
      )}

      {blocked ? (
        <p className="break-words py-3 text-xl text-foreground/80">{state.message}</p>
      ) : (
        <>
          {strip ?? <p className="mb-3 shrink-0 text-lg text-foreground/80">Nothing is playing. Tap a room to start your Spotify there.</p>}

          <div ref={grid.gridRef} className={`min-h-0 overflow-hidden ${onePage ? "" : "flex-1"}`}>
            {tooSmall ? (
              <p className="text-lg text-foreground/75">Not enough room for the rooms. Close the keyboard or make the window taller.</p>
            ) : (
              <div className="flex" style={{ gap: GAP_PX }}>
              {inlinePager && pages > 1 && (
                <button type="button" onClick={() => setPage(current - 1)} disabled={current === 0} aria-label="Previous rooms"
                  className="flex shrink-0 items-center justify-center rounded-2xl border-2 border-border active:bg-muted disabled:opacity-40" style={{ width: SIDE_PAGER_W_PX }}>
                  <ChevronLeft className="h-8 w-8" />
                </button>
              )}
              <ul className="grid min-w-0 flex-1" style={{ gap: GAP_PX, gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`, gridAutoRows: rowPx }}>
                {shown.map(room => {
                  const on = !!focus && focus.roomIds.includes(room.id);
                  const elsewhere = !on && active.find(group => group.roomIds.includes(room.id) && group.playback === "playing");
                  return (
                    <li key={room.id} className="min-w-0">
                      <button
                        type="button"
                        role="switch"
                        aria-checked={on}
                        aria-label={`${room.name}: ${on ? "playing here" : "off"}`}
                        onClick={() => toggleRoom(room)}
                        disabled={busy !== null}
                        className={`flex h-full w-full items-center gap-3 rounded-2xl border-2 px-4 text-left disabled:opacity-70 ${on ? "border-primary bg-primary/10" : "border-white/50 bg-white/55 active:bg-white/80 dark:border-white/10 dark:bg-white/5"}`}
                      >
                        <span className="min-w-0 flex-1">
                          <FitText className="text-lg font-bold" min={0.7} oneLine>{room.name}</FitText>
                          <FitText className="text-base text-foreground/75" min={0.75} oneLine>
                            {on ? "Playing here" : elsewhere ? `Playing ${elsewhere.nowPlaying?.title ?? "something else"}` : "Off"}
                          </FitText>
                        </span>
                        {busy === room.id ? <Loader2 className="h-7 w-7 shrink-0 animate-spin text-primary" /> : (
                          <span aria-hidden className={`relative h-8 w-14 shrink-0 rounded-full transition-colors ${on ? "bg-primary" : "bg-foreground/25"}`}>
                            <span className={`absolute top-1 h-6 w-6 rounded-full shadow transition-all ${on ? "left-7 bg-primary-foreground" : "left-1 bg-white"}`} />
                          </span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
              {inlinePager && pages > 1 && (
                <button type="button" onClick={() => setPage(current + 1)} disabled={current >= pages - 1} aria-label={`More rooms, page ${current + 1} of ${pages}`}
                  className="flex shrink-0 flex-col items-center justify-center rounded-2xl border-2 border-border active:bg-muted disabled:opacity-40" style={{ width: SIDE_PAGER_W_PX }}>
                  <ChevronRight className="h-8 w-8" />
                  <span className="text-sm font-semibold tabular-nums text-foreground/75">{current + 1}/{pages}</span>
                </button>
              )}
              </div>
            )}
          </div>

          {pages > 1 && !inlinePager && (
            <div className="mt-3 flex shrink-0 items-center gap-3">
              <button type="button" onClick={() => setPage(current - 1)} disabled={current === 0} aria-label="Previous rooms"
                className="flex h-16 flex-1 items-center justify-center gap-2 rounded-2xl border-2 border-border text-xl font-bold active:bg-muted disabled:opacity-40">
                <ChevronLeft className="h-7 w-7" /> Back
              </button>
              <span className="w-24 text-center text-lg font-semibold tabular-nums text-foreground/75">{current + 1} of {pages}</span>
              <button type="button" onClick={() => setPage(current + 1)} disabled={current >= pages - 1} aria-label="More rooms"
                className="flex h-16 flex-1 items-center justify-center gap-2 rounded-2xl border-2 border-border text-xl font-bold active:bg-muted disabled:opacity-40">
                Next <ChevronRight className="h-7 w-7" />
              </button>
            </div>
          )}
        </>
      )}
    </section>
    </div>
  );
}
