import { useEffect, useRef, useState } from "react";
import { Link } from "wouter";
import {
  ChevronDown, ChevronUp, Disc3, Laptop, ListMusic, Loader2, Mic2, Music, Pause, Play, Search, SkipBack, SkipForward, Speaker, Volume2, X,
} from "lucide-react";
import { DEVICE_NAME } from "./useWebPlayback";
import { useMusic } from "./MusicContext";
import { hiddenExplicitNote, resultKindLabel, useMusicSearch, type MusicSearchResult } from "./useMusicSearch";
import { settingsLink } from "@/lib/settingsLinks";

// The signed-in app's music bar: a slim now-playing bar under the page
// (docked on desktop and tablet, floating above the tab bar on phones) that
// opens into a panel with every control. Its state comes from MusicProvider
// (MusicContext.tsx), mounted once in Shell, so it keeps playing while you
// move between pages; the Music page shares the same player.

export function IconButton({ label, onClick, disabled, primary, size = "md", children }: {
  label: string; onClick: () => void; disabled?: boolean; primary?: boolean; size?: "md" | "lg"; children: React.ReactNode;
}) {
  const box = primary ? (size === "lg" ? "h-12 w-12" : "h-10 w-10") : (size === "lg" ? "h-11 w-11" : "h-10 w-10");
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
      className={`flex shrink-0 items-center justify-center rounded-full transition-colors disabled:opacity-35 ${box} ${primary
        ? "bg-primary text-primary-foreground shadow-sm hover:bg-primary/90"
        : "text-foreground hover:bg-muted"}`}
    >
      {children}
    </button>
  );
}

export function Artwork({ url, className }: { url: string | null | undefined; className: string }) {
  return (
    <div className={`flex shrink-0 items-center justify-center overflow-hidden bg-muted ${className}`}>
      {url
        ? <img src={url} alt="" className="h-full w-full object-cover" referrerPolicy="no-referrer" />
        : <Music className="h-1/2 w-1/2 max-h-6 max-w-6 text-muted-foreground" />}
    </div>
  );
}

function ResultIcon({ type }: { type: MusicSearchResult["type"] }) {
  const Icon = type === "artist" ? Mic2 : type === "album" ? Disc3 : type === "playlist" ? ListMusic : Music;
  return <Icon className="h-4 w-4 text-muted-foreground" />;
}

export type MusicSearch = ReturnType<typeof useMusicSearch>;

/** The panel's search box. Its state lives in MusicPlayer so the bar's search button can open it. */
export function SearchField({ search, inputRef, disabled }: {
  search: MusicSearch; inputRef: React.RefObject<HTMLInputElement | null>; disabled: boolean;
}) {
  return (
    <form
      role="search"
      onSubmit={event => { event.preventDefault(); search.search(); }}
      className="flex items-center gap-2 rounded-xl border border-border bg-background px-3 focus-within:border-primary"
    >
      <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <input
        ref={inputRef}
        type="search"
        value={search.query}
        maxLength={search.maxLength}
        disabled={disabled}
        onChange={event => search.setQuery(event.target.value)}
        placeholder="Search songs, artists, albums"
        aria-label="Search Spotify"
        autoComplete="off"
        enterKeyHint="search"
        className="h-10 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-sm placeholder:text-muted-foreground disabled:opacity-50 sm:text-sm [&::-webkit-search-cancel-button]:hidden"
      />
      {search.loading
        ? <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted-foreground" />
        : search.query && (
          <button type="button" aria-label="Clear search" onClick={() => { search.clear(); inputRef.current?.focus(); }} className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground">
            <X className="h-4 w-4" />
          </button>
        )}
    </form>
  );
}

/** Search results: songs first, then artists, albums and playlists. A tap plays it where music is playing, or here. */
export function SearchResults({ search, disabled, onPlay }: {
  search: MusicSearch; disabled: boolean; onPlay: (result: MusicSearchResult) => Promise<boolean>;
}) {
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

  if (search.message) return <p role="alert" className="text-xs font-semibold text-destructive">{search.message}</p>;
  if (search.empty && !search.loading) {
    return <p className="py-6 text-center text-sm text-muted-foreground">Nothing found.{hiddenNote ? " Explicit songs are hidden." : ""}</p>;
  }
  if (list.length === 0) {
    return (
      <p className="py-6 text-center text-sm text-muted-foreground">
        {search.loading ? "Searching…" : "Keep typing to search Spotify."}
      </p>
    );
  }
  return (
    <>
      <ul className="space-y-0.5" aria-label="Search results">
        {list.map(result => {
          const key = `${result.type}:${result.id}`;
          return (
            <li key={key}>
              <button
                type="button"
                disabled={disabled || playing !== null}
                onClick={() => void play(result)}
                aria-label={`Play ${resultKindLabel(result.type).toLowerCase()} ${result.name}`}
                className="flex min-h-11 w-full items-center gap-3 rounded-lg px-1 py-1 text-left hover:bg-muted disabled:opacity-50"
              >
                <span className={`flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden bg-muted ${result.type === "artist" ? "rounded-full" : "rounded-md"}`}>
                  {playing === key
                    ? <Loader2 className="h-4 w-4 animate-spin text-primary" />
                    : result.imageUrl
                      ? <img src={result.imageUrl} alt="" className="h-full w-full object-cover" referrerPolicy="no-referrer" loading="lazy" />
                      : <ResultIcon type={result.type} />}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{result.name}</span>
                  <span className="block truncate text-xs text-muted-foreground">
                    {result.explicit && <span className="mr-1 rounded bg-muted px-1 text-[10px] font-bold">E</span>}
                    {result.type === "artist" ? "Artist" : `${resultKindLabel(result.type)}${result.subtitle ? ` · ${result.subtitle.replace(/^Playlist · /, "")}` : ""}`}
                  </span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {hiddenNote && <p className="mt-2 text-[11px] text-muted-foreground">{hiddenNote}</p>}
    </>
  );
}

export function MusicPlayer({ compact = false, onVisibleChange }: {
  /** The app's compact density: the phone tab bar is shorter, so the bar sits lower. */
  compact?: boolean;
  /** Tells Shell whether the bar is showing, so phone pages leave room for it. */
  onVisibleChange?: (visible: boolean) => void;
}) {
  const music = useMusic();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const search = useMusicSearch("/api/spotify/player/search");

  // The panel closes on Escape or a click anywhere outside the player.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    const onPointer = (event: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [open]);

  const visible = !!music?.visible;
  useEffect(() => { onVisibleChange?.(visible); }, [visible, onVisibleChange]);

  if (!music || !music.visible || !music.state) return null;
  const {
    canManageSpotify, state, busy, volume, setVolume, setVolumeTo, canPlayHere, web, send, nowPlaying, activeSpeaker, playingHere,
    reconnect, outage, controlsOff, canVolume, alert, title, subtitle, whereLabel, playHere, playPlaylist, playResult, togglePlay, playDisabled,
  } = music;

  const canSearch = !reconnect && !outage;
  const searching = canSearch && search.query.trim().length > 0;
  const openSearch = () => {
    setOpen(true);
    window.setTimeout(() => searchInputRef.current?.focus(), 30);
  };

  const playIcon = busy === "play" || busy === "pause" || web.status === "starting"
    ? <Loader2 className="h-4 w-4 animate-spin" />
    : nowPlaying?.isPlaying ? <Pause className="h-4 w-4" fill="currentColor" /> : <Play className="ml-0.5 h-4 w-4" fill="currentColor" />;

  const transport = (size: "md" | "lg", withPrevious: boolean) => (
    <>
      {withPrevious && (
        <IconButton size={size} label="Previous" onClick={() => void send("previous")} disabled={controlsOff || !nowPlaying}>
          <SkipBack className="h-4 w-4" />
        </IconButton>
      )}
      <IconButton size={size} primary label={nowPlaying?.isPlaying ? "Pause" : "Play"} disabled={playDisabled} onClick={togglePlay}>
        {playIcon}
      </IconButton>
      <IconButton size={size} label="Next" onClick={() => void send("next")} disabled={controlsOff || !nowPlaying || !nowPlaying.canSkip}>
        <SkipForward className="h-4 w-4" />
      </IconButton>
    </>
  );

  const volumeSlider = (className: string) => canVolume && (
    <label className={`flex items-center gap-2 ${className}`}>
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
        className="h-1.5 min-w-0 flex-1 cursor-pointer appearance-none rounded-full [&::-moz-range-thumb]:h-3.5 [&::-moz-range-thumb]:w-3.5 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-primary [&::-webkit-slider-thumb]:h-3.5 [&::-webkit-slider-thumb]:w-3.5 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-primary"
      />
    </label>
  );

  // The phone tab bar is 64px tall (56px compact) and floats 0.75rem up; the bar sits 0.5rem above it.
  const phoneBottom = `calc(max(env(safe-area-inset-bottom), 0.75rem) + ${compact ? "56px" : "64px"} + 0.5rem)`;

  return (
    <section
      ref={rootRef}
      aria-label="Music"
      data-testid="music-player"
      style={{ ["--music-bar-bottom" as string]: phoneBottom }}
      className="fixed inset-x-2 bottom-[var(--music-bar-bottom)] z-30 md:relative md:inset-auto md:bottom-auto md:z-20 md:shrink-0"
    >
      {/* ── The panel: every control, opened from the bar ── */}
      {open && (
        <div
          id="music-panel"
          role="dialog"
          aria-label="Music player"
          className="absolute inset-x-0 bottom-full mb-2 flex max-h-[min(70dvh,34rem)] flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-xl md:inset-x-auto md:right-4 md:mb-3 md:w-[22rem] lg:right-8"
        >
          <div className="flex items-center justify-between border-b border-border px-4 py-2.5">
            <p className="flex items-center gap-2 text-sm font-bold text-foreground">
              <Music className="h-4 w-4 text-primary" /> Music
            </p>
            <button
              type="button"
              aria-label="Close music player"
              onClick={() => setOpen(false)}
              className="flex h-8 w-8 items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {canSearch && (
            <div className="border-b border-border px-4 py-3">
              <SearchField search={search} inputRef={searchInputRef} disabled={false} />
            </div>
          )}

          <div className="min-h-0 flex-1 overflow-y-auto p-4 [scrollbar-width:thin]">
            {searching ? (
              <>
                {alert && <p role="alert" className="mb-3 text-xs font-semibold text-destructive">{alert}</p>}
                <SearchResults search={search} disabled={controlsOff} onPlay={playResult} />
              </>
            ) : (<>
            <div className="flex items-center gap-3">
              <Artwork url={nowPlaying?.imageUrl} className="h-16 w-16 rounded-xl" />
              <div className="min-w-0 flex-1">
                <p className="truncate font-bold text-foreground">{title}</p>
                <p className="truncate text-sm text-muted-foreground">{subtitle}</p>
                {!reconnect && !outage && (
                  <p className="mt-0.5 flex items-center gap-1.5 truncate text-xs text-muted-foreground">
                    {playingHere ? <Laptop className="h-3.5 w-3.5 shrink-0" /> : <Speaker className="h-3.5 w-3.5 shrink-0" />}
                    <span className="truncate">{playingHere ? "Playing on this computer" : activeSpeaker ? `On ${activeSpeaker.name}` : "No speaker playing"}</span>
                  </p>
                )}
              </div>
            </div>

            <div className="mt-3 flex items-center justify-center gap-2">{transport("lg", true)}</div>
            {volumeSlider("mt-3")}

            {web.autoplayBlocked && (
              <button
                type="button"
                onClick={() => void web.allowSound()}
                className="mt-3 w-full rounded-lg bg-amber-500/15 px-3 py-2 text-xs font-bold text-amber-800 hover:bg-amber-500/25 dark:text-amber-300"
              >
                Your browser paused the sound. Click to hear it.
              </button>
            )}

            {canPlayHere && !reconnect && !outage && !playingHere && (
              state.playerReady ? (
                <div className="mt-3">
                  <button
                    type="button"
                    onClick={() => void playHere()}
                    disabled={busy !== null || web.status === "starting"}
                    className="flex w-full items-center justify-center gap-2 rounded-xl border border-primary/30 px-3 py-2 text-sm font-bold text-primary transition-colors hover:bg-primary/5 disabled:opacity-60"
                  >
                    {web.status === "starting" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Laptop className="h-4 w-4" />}
                    Play on this computer
                  </button>
                  <p className="mt-1 text-center text-[11px] text-muted-foreground">Shows in Spotify as "{DEVICE_NAME}"</p>
                </div>
              ) : (
                <p className="mt-3 text-xs text-muted-foreground">
                  {canManageSpotify
                    ? <><Link href={settingsLink("music", "spotify")} onClick={() => setOpen(false)} className="font-semibold text-primary hover:underline">Reconnect Spotify</Link> to play on this computer.</>
                    : "Reconnect Spotify to play on this computer (a household admin can, in Settings)."}
                </p>
              )
            )}

            {reconnect && canManageSpotify && (
              <Link href={settingsLink("music", "spotify")} onClick={() => setOpen(false)} className="mt-3 block text-sm font-semibold text-primary hover:underline">Reconnect in Settings</Link>
            )}

            {alert && <p role="alert" className="mt-3 text-xs font-semibold text-destructive">{alert}</p>}

            {!reconnect && state.playlists.length > 0 && (
              <div className="mt-4 border-t border-border pt-3">
                <p className="mb-1.5 flex items-center gap-2 px-1 text-xs font-bold uppercase tracking-wide text-muted-foreground">
                  <ListMusic className="h-3.5 w-3.5" /> Playlists
                </p>
                <ul className="space-y-0.5">
                  {state.playlists.map(playlist => (
                    <li key={playlist.id}>
                      <button
                        type="button"
                        disabled={controlsOff}
                        onClick={() => playPlaylist(playlist)}
                        className="flex min-h-11 w-full items-center gap-3 rounded-lg px-1 py-1 text-left text-sm hover:bg-muted disabled:opacity-50"
                      >
                        <span className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-md bg-muted">
                          {playlist.imageUrl
                            ? <img src={playlist.imageUrl} alt="" className="h-full w-full object-cover" referrerPolicy="no-referrer" loading="lazy" />
                            : <ListMusic className="h-4 w-4 text-muted-foreground" />}
                        </span>
                        <span className="min-w-0 flex-1 truncate font-medium">{playlist.name}</span>
                        {playlist.trackCount !== null && <span className="shrink-0 text-xs text-muted-foreground">{playlist.trackCount}</span>}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            </>)}
          </div>
        </div>
      )}

      {/* ── The bar ── */}
      <div className="rounded-2xl border border-border bg-card shadow-lg md:rounded-none md:border-x-0 md:border-b-0 md:shadow-none">
        <div className={`mx-auto flex max-w-6xl items-center gap-2 px-2 md:gap-3 ${compact ? "py-1.5 md:px-5" : "py-2 md:px-8"}`}>
          <button
            type="button"
            onClick={() => setOpen(value => !value)}
            aria-expanded={open}
            aria-controls="music-panel"
            aria-label={open ? "Close music player" : "Open music player"}
            className="group flex min-w-0 flex-1 items-center gap-3 rounded-xl p-1 text-left transition-colors hover:bg-muted/60 md:max-w-sm"
          >
            <Artwork url={nowPlaying?.imageUrl} className="h-10 w-10 rounded-lg" />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-bold text-foreground">{title}</span>
              <span className="block truncate text-xs text-muted-foreground">
                {reconnect || outage || !nowPlaying ? subtitle : nowPlaying.subtitle}
              </span>
            </span>
          </button>

          <div className="flex shrink-0 items-center gap-1 lg:flex-1 lg:justify-center">
            <span className="hidden md:contents">{transport("md", true)}</span>
            <span className="contents md:hidden">{transport("md", false)}</span>
          </div>

          <div className="hidden min-w-0 shrink-0 items-center justify-end gap-3 md:flex lg:max-w-sm lg:flex-1">
            {!reconnect && !outage && (
              <span className="hidden min-w-0 items-center gap-1.5 text-xs text-muted-foreground lg:flex" title={whereLabel}>
                {playingHere ? <Laptop className="h-3.5 w-3.5 shrink-0" /> : <Speaker className="h-3.5 w-3.5 shrink-0" />}
                <span className="truncate">{whereLabel}</span>
              </span>
            )}
            {volumeSlider("hidden w-28 xl:flex")}
            {canSearch && (
              <button
                type="button"
                onClick={openSearch}
                aria-label="Search Spotify"
                title="Search Spotify"
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                <Search className="h-5 w-5" />
              </button>
            )}
            <button
              type="button"
              onClick={() => setOpen(value => !value)}
              aria-expanded={open}
              aria-controls="music-panel"
              aria-label={open ? "Close music player" : "More music controls"}
              title={open ? "Close" : "Speakers, playlists, search and more"}
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              {open ? <ChevronDown className="h-5 w-5" /> : <ChevronUp className="h-5 w-5" />}
            </button>
          </div>
        </div>
        {alert && !open && (
          <p role="alert" className="px-4 pb-2 text-center text-xs font-semibold text-destructive">{alert}</p>
        )}
      </div>
    </section>
  );
}
