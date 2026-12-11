import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Cast, ChevronLeft, ChevronRight, Loader2, Minus, Music, Pause, Play, Plus, Repeat2, SkipForward, Speaker, Waves, X } from "lucide-react";

// The wall screen's Rooms: where the music plays, through the household's
// Sonos system. Spotify picks what plays (the rest of the Music tab); this
// picks which rooms play it together. Talks only to /api/kiosk/sonos*; the
// server holds the Sonos login. Anything going wrong stays inside this view.
//
// Nothing on the wall screen scrolls: the rooms are tiles of a fixed height,
// a page at a time, sized to however much room the screen has.

export interface SonosRoom { id: string; name: string; groupId: string }
export interface SonosNowPlaying { title: string; subtitle: string; imageUrl: string | null; source: string | null }
export interface SonosGroup {
  id: string; name: string; coordinatorId: string; roomIds: string[];
  playback: "playing" | "paused" | "idle"; volume: number | null; nowPlaying: SonosNowPlaying | null;
}
export interface SonosState { problem: string | null; message: string | null; rooms: SonosRoom[]; groups: SonosGroup[] }

const POLL_MS = 4_000;
const NOTE_MS = 6_000;
const VOLUME_STEP = 5;
/** Problems that mean there's no Sonos to control at all. */
const BLOCKING = new Set(["not_set_up", "not_connected", "reconnect", "no_household"]);
const TILE_PX = 76;
const TILE_MIN_W_PX = 260;
const GAP_PX = 12;
const PAGER_PX = 64 + 12;
/** The wall screen's frosted panels over the background photo (same as pages/Kiosk.tsx). */
const GLASS = "border border-white/40 bg-white/72 shadow-[0_8px_32px_-12px_rgb(0_0_0/0.35)] backdrop-blur-2xl dark:border-white/10 dark:bg-neutral-950/55";

/**
 * Sonos rooms for the Music tab. `available` is true once Sonos answers with
 * rooms, so the tab only offers Rooms in a house that has them.
 */
export function useSonosRooms(enabled = true) {
  const [state, setState] = useState<SonosState | null>(null);
  const [offline, setOffline] = useState(false);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/kiosk/sonos", { cache: "no-store" });
      if (!response.ok) throw new Error(String(response.status));
      setState(await response.json() as SonosState);
      setOffline(false);
    } catch {
      setOffline(true);
    }
  }, []);

  useEffect(() => {
    if (!enabled) return;
    void load();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [enabled, load]);

  /** Sends one command; resolves to null when it worked, else what to tell the family. */
  const send = useCallback(async (action: string, body: object = {}): Promise<string | null> => {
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
  }, [load]);

  const available = !!state && !(state.problem && BLOCKING.has(state.problem)) && state.rooms.length > 0;
  return { state, offline, available, setState, send, reload: load };
}

export type SonosRoomsApi = ReturnType<typeof useSonosRooms>;

/** Columns and whole rows of tiles that fit the measured grid. */
function useGridRoom() {
  const ref = useRef<HTMLDivElement | null>(null);
  const [room, setRoom] = useState({ height: 0, width: 0 });
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => setRoom({ height: element.clientHeight, width: element.clientWidth });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const columns = Math.max(1, Math.min(4, Math.floor((room.width + GAP_PX) / (TILE_MIN_W_PX + GAP_PX))));
  return { ref, height: room.height, columns };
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
  const grid = useGridRoom();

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
      <section className={`rounded-[1.75rem] p-5 ${GLASS}`}>
        {offline ? <p className="text-xl text-foreground/75">Sonos isn't available right now.</p> : <Loader2 className="h-8 w-8 animate-spin text-foreground/75" />}
      </section>
    );
  }

  const active = playingGroups(state);
  // The group the switches and volume act on: the one picked, else whatever is playing.
  // Group ids change on every regroup, so follow the picked group by its coordinator.
  const focus = active.find(group => group.coordinatorId === focusId) ?? active[0] ?? null;
  const blocked = !!state.problem && BLOCKING.has(state.problem);
  const message = note ?? (state.problem && !blocked ? state.message : null) ?? (offline ? "No connection. Showing the last rooms we saw." : null);

  const rows = rowsIn(grid.height);
  const onePage = state.rooms.length <= rows * grid.columns;
  const perPage = Math.max(1, (onePage ? rows : rowsIn(grid.height - PAGER_PX)) * grid.columns);
  const pages = onePage ? 1 : Math.ceil(state.rooms.length / perPage);
  const current = Math.min(page, pages - 1);
  const shown = state.rooms.slice(current * perPage, current * perPage + perPage);
  const tooSmall = grid.height > 0 && rows === 0;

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

  const togglePlay = (group: SonosGroup) => {
    const playing = group.playback === "playing";
    setState(prev => prev && { ...prev, groups: prev.groups.map(g => (g.id === group.id ? { ...g, playback: playing ? "paused" : "playing" } : g)) });
    void run("play", playing ? "pause" : "play", { roomId: group.coordinatorId });
  };

  const everywhereDone = !!focus && focus.roomIds.length === state.rooms.length;
  const nextFocus = active.length > 1 && focus ? active[(active.indexOf(focus) + 1) % active.length] : null;

  return (
    <section className={`flex min-h-0 flex-1 flex-col overflow-hidden rounded-[1.75rem] p-5 ${GLASS}`} data-testid="sonos-rooms">
      <div className="mb-3 flex min-h-14 shrink-0 items-center gap-3">
        <span className="flex min-w-0 flex-1 items-center gap-2 text-base font-bold uppercase tracking-[0.12em] text-foreground/75">
          <Speaker className="h-5 w-5 shrink-0" /> <span className="truncate">Rooms</span>
        </span>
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
          <button type="button" onClick={onOtherSpeakers} aria-label="Other speakers: phones, TVs, computers" className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl border-2 border-border active:bg-muted">
            <Cast className="h-6 w-6" />
          </button>
        )}
        {onClose && (
          <button type="button" onClick={onClose} aria-label="Close rooms" className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl border-2 border-border active:bg-muted">
            <X className="h-6 w-6" />
          </button>
        )}
      </div>

      {message && (
        <p role="alert" className="mb-3 line-clamp-2 shrink-0 rounded-2xl bg-destructive/10 px-4 py-2 text-lg font-semibold text-destructive dark:bg-red-500/20 dark:text-red-200">
          {message}
        </p>
      )}

      {blocked ? (
        <p className="py-3 text-xl text-foreground/80">{state.message}</p>
      ) : (
        <>
          {focus ? (
            <div className="mb-3 flex h-[5.5rem] shrink-0 items-center gap-3 rounded-2xl bg-white/55 p-2 dark:bg-white/5" data-testid="sonos-group">
              <span className="flex h-[4.5rem] w-[4.5rem] shrink-0 items-center justify-center overflow-hidden rounded-xl bg-muted">
                {focus.nowPlaying?.imageUrl
                  ? <img src={focus.nowPlaying.imageUrl} alt="" className="h-full w-full object-cover" referrerPolicy="no-referrer" />
                  : <Music className="h-8 w-8 text-foreground/75" />}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-lg font-bold leading-snug">{focus.nowPlaying?.title ?? "Paused"}</span>
                <span className="block truncate text-base text-foreground/75">{groupLabel(focus, state.rooms)}</span>
              </span>
              <button
                type="button"
                aria-label={focus.playback === "playing" ? "Pause" : "Play"}
                onClick={() => togglePlay(focus)}
                disabled={busy === "play"}
                className="flex h-16 w-16 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground active:scale-95 disabled:opacity-50"
              >
                {focus.playback === "playing" ? <Pause className="h-8 w-8" /> : <Play className="ml-1 h-8 w-8" />}
              </button>
              <button
                type="button"
                aria-label="Next song"
                onClick={() => void run("next", "next", { roomId: focus.coordinatorId })}
                disabled={busy !== null}
                className="hidden h-14 w-14 shrink-0 items-center justify-center rounded-full border-2 border-border active:bg-muted disabled:opacity-40 min-[560px]:flex"
              >
                <SkipForward className="h-6 w-6" />
              </button>
              {focus.volume !== null && (
                <span className="flex shrink-0 items-center gap-1">
                  <button type="button" aria-label="Quieter" onClick={() => changeVolume(focus, -VOLUME_STEP)} disabled={focus.volume <= 0}
                    className="flex h-14 w-14 items-center justify-center rounded-2xl border-2 border-border active:bg-muted disabled:opacity-40">
                    <Minus className="h-6 w-6" />
                  </button>
                  <span className="w-12 text-center text-lg font-bold tabular-nums" aria-label={`Volume ${focus.volume}`}>{focus.volume}</span>
                  <button type="button" aria-label="Louder" onClick={() => changeVolume(focus, VOLUME_STEP)} disabled={focus.volume >= 100}
                    className="flex h-14 w-14 items-center justify-center rounded-2xl border-2 border-border active:bg-muted disabled:opacity-40">
                    <Plus className="h-6 w-6" />
                  </button>
                </span>
              )}
              {nextFocus && (
                <button type="button" aria-label={`Show ${groupLabel(nextFocus, state.rooms)}`} onClick={() => setFocusId(nextFocus.coordinatorId)}
                  className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl border-2 border-border active:bg-muted">
                  <Repeat2 className="h-6 w-6" />
                </button>
              )}
            </div>
          ) : (
            <p className="mb-3 line-clamp-2 shrink-0 text-lg text-foreground/80">Nothing is playing. Tap a room to start your Spotify there.</p>
          )}

          {/* Measured with the pager's space included, so pages don't shrink twice. */}
          <div ref={grid.ref} className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <div className="min-h-0 flex-1 overflow-hidden">
            {tooSmall ? (
              <p className="text-lg text-foreground/75">Not enough room to show the rooms here.</p>
            ) : (
              <ul className="grid" style={{ gap: GAP_PX, gridTemplateColumns: `repeat(${grid.columns}, minmax(0, 1fr))`, gridAutoRows: TILE_PX }}>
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
                          <span className="block truncate text-lg font-bold">{room.name}</span>
                          <span className="block truncate text-base text-foreground/75">
                            {on ? "Playing here" : elsewhere ? `Playing ${elsewhere.nowPlaying?.title ?? "something else"}` : "Off"}
                          </span>
                        </span>
                        {busy === room.id ? <Loader2 className="h-7 w-7 shrink-0 animate-spin text-primary" /> : (
                          <span aria-hidden className={`relative h-8 w-14 shrink-0 rounded-full transition-colors ${on ? "bg-primary" : "bg-foreground/25"}`}>
                            <span className={`absolute top-1 h-6 w-6 rounded-full bg-white shadow transition-all ${on ? "left-7" : "left-1"}`} />
                          </span>
                        )}
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {pages > 1 && (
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
          </div>
        </>
      )}
    </section>
  );
}
