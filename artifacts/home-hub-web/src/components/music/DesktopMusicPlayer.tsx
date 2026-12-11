import { useCallback, useEffect, useState } from "react";
import { Link } from "wouter";
import {
  ChevronDown, ChevronUp, Disc3, Laptop, ListMusic, Loader2, Mic2, Music, Pause, Play, Search, SkipBack, SkipForward, Speaker, Volume2, X,
} from "lucide-react";
import { DEVICE_NAME, WEB_PLAYBACK_MESSAGES, canPlayInThisBrowser, useWebPlayback } from "./useWebPlayback";
import { hiddenExplicitNote, resultKindLabel, useMusicSearch, type MusicSearchResult } from "./useMusicSearch";

// The desktop sidebar's music player (mounted in Shell, so it keeps playing
// while you move between pages). It works the household's Spotify like the
// wall screen does, through the signed-in /api/spotify/player routes, and can
// also play on this computer with Spotify's Web Playback SDK.

interface SpeakerInfo { id: string; name: string; type: string; isActive: boolean; volumePercent: number | null; supportsVolume: boolean }
interface NowPlaying {
  isPlaying: boolean; title: string; subtitle: string; imageUrl: string | null; speaker: SpeakerInfo | null; canSkip: boolean;
}
interface Playlist { id: string; name: string; imageUrl: string | null; trackCount: number | null }
interface PlayerState {
  problem: string | null;
  message: string | null;
  playerReady: boolean;
  playerMessage?: string | null;
  nowPlaying: NowPlaying | null;
  speakers: SpeakerInfo[];
  playlists: Playlist[];
}

const POLL_MS = 10_000;
/** Nothing to show at all: Spotify isn't set up or connected, or this account can't use it. */
const HIDDEN = new Set(["not_set_up", "not_connected"]);

function IconButton({ label, onClick, disabled, primary, children }: {
  label: string; onClick: () => void; disabled?: boolean; primary?: boolean; children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
      className={`flex shrink-0 items-center justify-center rounded-full transition-colors disabled:opacity-35 ${primary
        ? "h-10 w-10 bg-primary text-primary-foreground hover:bg-primary/90"
        : "h-9 w-9 text-foreground hover:bg-muted"}`}
    >
      {children}
    </button>
  );
}

function ResultIcon({ type }: { type: MusicSearchResult["type"] }) {
  const Icon = type === "artist" ? Mic2 : type === "album" ? Disc3 : type === "playlist" ? ListMusic : Music;
  return <Icon className="h-3.5 w-3.5 text-muted-foreground" />;
}

/** Search Spotify from the sidebar. Results play where music is playing, or on this computer. */
function SidebarSearch({ disabled, onPlay }: { disabled: boolean; onPlay: (result: MusicSearchResult) => Promise<boolean> }) {
  const search = useMusicSearch("/api/spotify/player/search");
  const [playing, setPlaying] = useState<string | null>(null);
  const results = search.results;
  const list = results ? [
    ...results.tracks.slice(0, 5), ...results.artists.slice(0, 3), ...results.albums.slice(0, 3), ...results.playlists.slice(0, 3),
  ] : [];
  const hiddenNote = hiddenExplicitNote(results, search.allowExplicit);
  const play = async (result: MusicSearchResult) => {
    setPlaying(`${result.type}:${result.id}`);
    try {
      if (await onPlay(result)) search.clear();
    } finally {
      setPlaying(null);
    }
  };
  return (
    <div className="mt-2">
      <form
        role="search"
        onSubmit={event => { event.preventDefault(); search.search(); }}
        className="flex items-center gap-1.5 rounded-lg border border-border bg-background px-2 focus-within:border-primary"
      >
        <Search className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <input
          type="search"
          value={search.query}
          maxLength={search.maxLength}
          onChange={event => search.setQuery(event.target.value)}
          placeholder="Search Spotify"
          aria-label="Search Spotify"
          autoComplete="off"
          className="h-8 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden"
        />
        {search.loading
          ? <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-muted-foreground" />
          : search.query && (
            <button type="button" aria-label="Clear search" onClick={search.clear} className="rounded p-0.5 text-muted-foreground hover:text-foreground">
              <X className="h-3.5 w-3.5" />
            </button>
          )}
      </form>
      {search.message && <p role="alert" className="mt-1 text-xs font-semibold text-destructive">{search.message}</p>}
      {search.empty && !search.loading && <p className="mt-1 text-xs text-muted-foreground">Nothing found.{hiddenNote ? " Explicit songs are hidden." : ""}</p>}
      {list.length > 0 && (
        <ul className="mt-1 max-h-56 space-y-0.5 overflow-y-auto" aria-label="Search results">
          {list.map(result => {
            const key = `${result.type}:${result.id}`;
            return (
              <li key={key}>
                <button
                  type="button"
                  disabled={disabled || playing !== null}
                  onClick={() => void play(result)}
                  aria-label={`Play ${resultKindLabel(result.type).toLowerCase()} ${result.name}`}
                  className="flex w-full items-center gap-2 rounded-lg px-1 py-1 text-left hover:bg-muted disabled:opacity-50"
                >
                  <span className={`flex h-7 w-7 shrink-0 items-center justify-center overflow-hidden bg-muted ${result.type === "artist" ? "rounded-full" : "rounded"}`}>
                    {playing === key
                      ? <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" />
                      : result.imageUrl
                        ? <img src={result.imageUrl} alt="" className="h-full w-full object-cover" referrerPolicy="no-referrer" loading="lazy" />
                        : <ResultIcon type={result.type} />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm">{result.name}</span>
                    <span className="block truncate text-[11px] text-muted-foreground">
                      {result.explicit && <span className="mr-1 rounded bg-muted px-1 font-bold">E</span>}
                      {result.type === "artist" ? "Artist" : `${resultKindLabel(result.type)}${result.subtitle ? ` · ${result.subtitle.replace(/^Playlist · /, "")}` : ""}`}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {list.length > 0 && hiddenNote && <p className="mt-1 text-[11px] text-muted-foreground">{hiddenNote}</p>}
    </div>
  );
}

export function DesktopMusicPlayer({ canManageSpotify }: { canManageSpotify: boolean }) {
  const [state, setState] = useState<PlayerState | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [showPlaylists, setShowPlaylists] = useState(false);
  const [volume, setVolume] = useState<number | null>(null);
  const [supported] = useState(canPlayInThisBrowser);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/spotify/player", { cache: "no-store" });
      if (response.status === 403) { setForbidden(true); return; }
      if (!response.ok) return;
      const next = await response.json() as PlayerState;
      setState(next);
      const speaker = next.nowPlaying?.speaker ?? next.speakers.find(s => s.isActive) ?? null;
      setVolume(speaker?.volumePercent ?? null);
    } catch {
      // Offline for a moment: keep what we had.
    }
  }, []);

  const web = useWebPlayback(useCallback(() => { window.setTimeout(() => void load(), 400); }, [load]));

  useEffect(() => {
    if (!supported) return;
    void load();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [load, supported]);

  useEffect(() => {
    if (!note) return;
    const timer = window.setTimeout(() => setNote(null), 8_000);
    return () => window.clearTimeout(timer);
  }, [note]);

  const send = useCallback(async (action: string, body: object = {}): Promise<boolean> => {
    setBusy(action);
    setNote(null);
    try {
      const response = await fetch(`/api/spotify/player/command/${action}`, {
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
      window.setTimeout(() => void load(), 700);
    }
  }, [load]);

  // Phones and tablets: the sidebar only shows on wide tablets; say why there's no player.
  if (!supported) {
    return (
      <p className="mb-3 rounded-xl bg-muted/50 px-3 py-2 text-xs text-muted-foreground" data-testid="music-unsupported">
        <Music className="mr-1 inline h-3.5 w-3.5" /> The music player works in a desktop browser.
      </p>
    );
  }
  if (forbidden || state === null || (state.problem && HIDDEN.has(state.problem))) return null;

  const nowPlaying = state.nowPlaying;
  const activeSpeaker = nowPlaying?.speaker ?? state.speakers.find(speaker => speaker.isActive) ?? null;
  const playingHere = !!web.deviceId && activeSpeaker?.id === web.deviceId;
  const reconnect = state.problem === "reconnect";
  const outage = !!state.problem && !reconnect;
  const controlsOff = reconnect || outage || busy !== null;
  const canVolume = !controlsOff && !!activeSpeaker?.supportsVolume && volume !== null;
  const webMessage = web.problem ? WEB_PLAYBACK_MESSAGES[web.problem] : null;

  /** Starts this computer's player, then plays something on it (or moves what's playing here). */
  const playHere = async (action: "transfer" | "play" | "play-item" = "transfer", body: object = {}): Promise<boolean> => {
    setNote(null);
    const deviceId = await web.start();
    if (!deviceId) return false;
    return send(action, { ...body, deviceId });
  };

  const playPlaylist = (playlist: Playlist) => {
    if (activeSpeaker) { void send("play", { playlistId: playlist.id }); return; }
    if (state.playerReady) { void playHere("play", { playlistId: playlist.id }); return; }
    setNote("Nothing is playing anywhere. Open Spotify on a speaker or phone first.");
  };

  const playResult = async (result: MusicSearchResult): Promise<boolean> => {
    const body = { type: result.type, id: result.id };
    if (activeSpeaker) return send("play-item", body);
    if (state.playerReady) return playHere("play-item", body);
    setNote("Nothing is playing anywhere. Open Spotify on a speaker or phone first.");
    return false;
  };

  const setVolumeTo = (percent: number) => {
    const clamped = Math.max(0, Math.min(100, Math.round(percent)));
    setVolume(clamped);
    void send("volume", { percent: clamped });
  };

  return (
    <section className="mb-3 rounded-2xl border border-border bg-background/60 p-3" aria-label="Music" data-testid="desktop-music-player">
      <div className="flex items-center gap-3">
        <div className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted">
          {nowPlaying?.imageUrl
            ? <img src={nowPlaying.imageUrl} alt="" className="h-full w-full object-cover" referrerPolicy="no-referrer" />
            : <Music className="h-5 w-5 text-muted-foreground" />}
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-bold text-foreground">
            {reconnect ? "Spotify needs reconnecting" : outage ? "Can't reach Spotify" : nowPlaying ? nowPlaying.title : "Nothing playing"}
          </p>
          <p className="truncate text-xs text-muted-foreground">
            {reconnect || outage ? state.message : nowPlaying ? nowPlaying.subtitle : "Pick a playlist or play here"}
          </p>
        </div>
      </div>

      <div className="mt-2 flex items-center justify-center gap-1">
        <IconButton label="Previous" onClick={() => void send("previous")} disabled={controlsOff || !nowPlaying}>
          <SkipBack className="h-4 w-4" />
        </IconButton>
        <IconButton
          primary
          label={nowPlaying?.isPlaying ? "Pause" : "Play"}
          disabled={controlsOff || (!nowPlaying && !activeSpeaker && !state.playerReady)}
          onClick={() => {
            if (nowPlaying?.isPlaying) {
              setState(current => current?.nowPlaying ? { ...current, nowPlaying: { ...current.nowPlaying, isPlaying: false } } : current);
              void send("pause");
            } else if (activeSpeaker) {
              setState(current => current?.nowPlaying ? { ...current, nowPlaying: { ...current.nowPlaying, isPlaying: true } } : current);
              void send("play");
            } else {
              void playHere();
            }
          }}
        >
          {busy === "play" || busy === "pause" || web.status === "starting"
            ? <Loader2 className="h-4 w-4 animate-spin" />
            : nowPlaying?.isPlaying ? <Pause className="h-4 w-4" fill="currentColor" /> : <Play className="ml-0.5 h-4 w-4" fill="currentColor" />}
        </IconButton>
        <IconButton label="Next" onClick={() => void send("next")} disabled={controlsOff || !nowPlaying || !nowPlaying.canSkip}>
          <SkipForward className="h-4 w-4" />
        </IconButton>
      </div>

      {canVolume && (
        <label className="mt-1 flex items-center gap-2">
          <Volume2 className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <input
            type="range"
            min={0}
            max={100}
            value={volume ?? 0}
            aria-label="Volume"
            onChange={event => setVolume(Number(event.target.value))}
            onPointerUp={event => setVolumeTo(Number((event.target as HTMLInputElement).value))}
            onKeyUp={event => setVolumeTo(Number((event.target as HTMLInputElement).value))}
            style={{ background: `linear-gradient(to right, hsl(var(--primary)) ${volume ?? 0}%, hsl(var(--muted)) ${volume ?? 0}%)` }}
            className="h-1.5 flex-1 cursor-pointer appearance-none rounded-full [&::-moz-range-thumb]:h-3.5 [&::-moz-range-thumb]:w-3.5 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-primary [&::-webkit-slider-thumb]:h-3.5 [&::-webkit-slider-thumb]:w-3.5 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-primary"
          />
        </label>
      )}

      {!reconnect && !outage && (
        <p className="mt-1.5 flex items-center gap-1.5 truncate text-xs text-muted-foreground">
          {playingHere ? <Laptop className="h-3.5 w-3.5 shrink-0" /> : <Speaker className="h-3.5 w-3.5 shrink-0" />}
          <span className="truncate">{playingHere ? "Playing on this computer" : activeSpeaker ? `On ${activeSpeaker.name}` : "No speaker playing"}</span>
        </p>
      )}

      {web.autoplayBlocked && (
        <button
          type="button"
          onClick={() => void web.allowSound()}
          className="mt-2 w-full rounded-lg bg-amber-500/15 px-2 py-1.5 text-xs font-bold text-amber-800 hover:bg-amber-500/25 dark:text-amber-300"
        >
          Your browser paused the sound. Click to hear it.
        </button>
      )}

      {!reconnect && !outage && !playingHere && (
        state.playerReady ? (
          <>
            <button
              type="button"
              onClick={() => void playHere()}
              disabled={busy !== null || web.status === "starting"}
              className="mt-2 flex w-full items-center justify-center gap-2 rounded-lg border border-primary/30 px-2 py-1.5 text-xs font-bold text-primary transition-colors hover:bg-primary/5 disabled:opacity-60"
            >
              {web.status === "starting" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Laptop className="h-3.5 w-3.5" />}
              Play on this computer
            </button>
            <p className="mt-1 text-center text-[11px] text-muted-foreground">Shows in Spotify as "{DEVICE_NAME}"</p>
          </>
        ) : (
          <p className="mt-2 text-xs text-muted-foreground">
            {canManageSpotify
              ? <><Link href="/settings?section=wall-screen" className="font-semibold text-primary hover:underline">Reconnect Spotify</Link> to play on this computer.</>
              : "Reconnect Spotify to play on this computer (a household admin can, in Settings)."}
          </p>
        )
      )}

      {reconnect && canManageSpotify && (
        <Link href="/settings?section=wall-screen" className="mt-2 block text-xs font-semibold text-primary hover:underline">Reconnect in Settings</Link>
      )}

      {(note || webMessage) && <p role="alert" className="mt-2 text-xs font-semibold text-destructive">{note ?? webMessage}</p>}

      {!reconnect && !outage && <SidebarSearch disabled={controlsOff} onPlay={playResult} />}

      {!reconnect && state.playlists.length > 0 && (
        <div className="mt-2 border-t border-border pt-2">
          <button
            type="button"
            onClick={event => {
              const opening = !showPlaylists;
              setShowPlaylists(opening);
              if (opening) {
                const section = event.currentTarget.closest("section");
                window.setTimeout(() => section?.scrollIntoView({ block: "nearest", behavior: "smooth" }), 50);
              }
            }}
            aria-expanded={showPlaylists}
            className="flex w-full items-center gap-2 rounded-lg px-1 py-1 text-xs font-bold text-muted-foreground hover:text-foreground"
          >
            <ListMusic className="h-3.5 w-3.5" />
            <span className="flex-1 text-left">Playlists</span>
            {showPlaylists ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
          </button>
          {showPlaylists && (
            <ul className="mt-1 max-h-40 space-y-0.5 overflow-y-auto">
              {state.playlists.map(playlist => (
                <li key={playlist.id}>
                  <button
                    type="button"
                    disabled={controlsOff}
                    onClick={() => playPlaylist(playlist)}
                    className="flex w-full items-center gap-2 rounded-lg px-1 py-1 text-left text-sm hover:bg-muted disabled:opacity-50"
                  >
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center overflow-hidden rounded bg-muted">
                      {playlist.imageUrl
                        ? <img src={playlist.imageUrl} alt="" className="h-full w-full object-cover" referrerPolicy="no-referrer" loading="lazy" />
                        : <ListMusic className="h-3.5 w-3.5 text-muted-foreground" />}
                    </span>
                    <span className="truncate">{playlist.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
