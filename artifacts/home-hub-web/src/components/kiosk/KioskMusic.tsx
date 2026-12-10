import { useCallback, useEffect, useRef, useState } from "react";
import { DEVICE_NAME, WEB_PLAYBACK_MESSAGES, type WebPlayback } from "@/components/music/useWebPlayback";
import { hiddenExplicitNote, resultKindLabel, useMusicSearch, type MusicSearchResult } from "@/components/music/useMusicSearch";
import {
  Cast, Check, Disc3, Laptop, ListMusic, Loader2, Mic2, Music, Pause, Play, Search, SkipBack, SkipForward, Smartphone, Speaker, Tv,
  Volume1, Volume2, X, type LucideIcon,
} from "lucide-react";

// The wall screen's Music tab: a remote for the household's Spotify speakers.
// It talks only to /api/kiosk/music*; the server holds the Spotify login.
// Anything going wrong here stays inside this tab.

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
/** Problems that mean there's nothing to control at all; the tab just explains. */
const BLOCKING = new Set(["not_set_up", "not_connected", "reconnect"]);

function speakerIcon(type: string): LucideIcon {
  switch (type.toLowerCase()) {
    case "smartphone": case "tablet": return Smartphone;
    case "computer": return Laptop;
    case "tv": return Tv;
    case "castaudio": case "castvideo": return Cast;
    default: return Speaker;
  }
}

function clockOf(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

function Panel({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return (
    <section className={`rounded-[1.75rem] border border-border/70 bg-card p-6 shadow-[0_1px_2px_rgb(0_0_0/0.04),0_8px_24px_-12px_rgb(0_0_0/0.12)] ${className}`}>
      {children}
    </section>
  );
}

function Heading({ Icon, children }: { Icon: LucideIcon; children: React.ReactNode }) {
  return (
    <h2 className="mb-4 flex items-center gap-3 text-base font-bold uppercase tracking-[0.12em] text-muted-foreground">
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-emerald-500/12 text-emerald-600 dark:text-emerald-400"><Icon className="h-5 w-5" /></span>
      {children}
    </h2>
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
        ? "h-28 w-28 bg-primary text-primary-foreground shadow-lg shadow-primary/30"
        : "h-20 w-20 border-2 border-border bg-background text-foreground active:bg-muted"}`}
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
 * "Play on this computer", only for a browser that is also signed in to
 * HomeHub (a parent's computer showing the wall screen), never the paired
 * tablet. It uses the signed-in app's player routes, not /api/kiosk.
 */
function PlayHereButton({ web, playingHere, onPlayed }: { web: WebPlayback; playingHere: boolean; onPlayed: () => void }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  if (playingHere) return null;
  const playHere = async () => {
    setBusy(true);
    setNote(null);
    try {
      const deviceId = await web.start();
      if (!deviceId) return;
      const response = await fetch("/api/spotify/player/command/transfer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ deviceId }),
      });
      const answer = await response.json().catch(() => null) as { ok?: boolean; error?: string } | null;
      if (!response.ok || answer?.ok !== true) setNote(answer?.error ?? "Spotify isn't available right now.");
    } catch {
      setNote("No connection. Try again in a moment.");
    } finally {
      setBusy(false);
      window.setTimeout(onPlayed, 700);
    }
  };
  const problem = note ?? (web.problem ? WEB_PLAYBACK_MESSAGES[web.problem] : null);
  return (
    <div className="mt-3">
      <button
        type="button"
        onClick={() => void playHere()}
        disabled={busy || web.status === "starting"}
        className="flex min-h-14 w-full items-center justify-center gap-3 rounded-2xl border-2 border-primary/40 text-xl font-bold text-primary active:bg-primary/10 disabled:opacity-60"
      >
        {busy || web.status === "starting" ? <Loader2 className="h-6 w-6 animate-spin" /> : <Laptop className="h-6 w-6" />}
        Play on this computer
      </button>
      {problem && <p role="alert" className="mt-2 text-lg font-semibold text-destructive">{problem}</p>}
    </div>
  );
}

function resultIcon(type: MusicSearchResult["type"]): LucideIcon {
  return type === "artist" ? Mic2 : type === "album" ? Disc3 : type === "playlist" ? ListMusic : Music;
}

/** One search result, sized for a finger on a wall tablet. */
function ResultButton({ result, onPlay, disabled, playing }: { result: MusicSearchResult; onPlay: () => void; disabled: boolean; playing: boolean }) {
  const Icon = resultIcon(result.type);
  return (
    <button
      type="button"
      onClick={onPlay}
      disabled={disabled}
      aria-label={`Play ${resultKindLabel(result.type).toLowerCase()} ${result.name}${result.subtitle && result.type !== "artist" ? ` by ${result.subtitle}` : ""}`}
      className="flex min-h-20 w-full items-center gap-4 rounded-2xl border border-border/70 bg-background p-2 pr-4 text-left active:bg-muted disabled:opacity-60"
    >
      <span className={`flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden bg-muted ${result.type === "artist" ? "rounded-full" : "rounded-xl"}`}>
        {result.imageUrl
          ? <img src={result.imageUrl} alt="" className="h-full w-full object-cover" referrerPolicy="no-referrer" loading="lazy" />
          : <Icon className="h-7 w-7 text-muted-foreground" />}
      </span>
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 text-lg font-bold leading-snug text-foreground">{result.name}</span>
        <span className="block truncate text-base text-muted-foreground">
          {result.type === "artist" ? "Artist" : `${resultKindLabel(result.type)}${result.subtitle ? ` · ${result.subtitle.replace(/^Playlist · /, "")}` : ""}`}
          {result.explicit && <span className="ml-2 rounded bg-muted px-1.5 text-sm font-bold">E</span>}
        </span>
      </span>
      {playing ? <Loader2 className="h-7 w-7 shrink-0 animate-spin text-primary" /> : <Play className="h-7 w-7 shrink-0 text-primary" fill="currentColor" />}
    </button>
  );
}

/**
 * Search Spotify and tap a result to play it on the speaker that's playing
 * (or the first one). Explicit songs are left out by the server unless a
 * parent allows them in Settings.
 */
function SearchPanel({ disabled, onPlay }: { disabled: boolean; onPlay: (result: MusicSearchResult, showError: (message: string) => void) => Promise<boolean> }) {
  const search = useMusicSearch("/api/kiosk/music/search");
  const [playing, setPlaying] = useState<string | null>(null);
  const [playError, setPlayError] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { setPlayError(null); }, [search.query]);
  const play = async (result: MusicSearchResult) => {
    setPlaying(`${result.type}:${result.id}`);
    setPlayError(null);
    try {
      if (await onPlay(result, setPlayError)) {
        search.clear();
        input.current?.blur(); // put the tablet's keyboard away
      }
    } finally {
      setPlaying(null);
    }
  };
  const results = search.results;
  const groups: Array<{ title: string; items: MusicSearchResult[] }> = results ? [
    { title: "Songs", items: results.tracks.slice(0, 6) },
    { title: "Artists", items: results.artists.slice(0, 4) },
    { title: "Albums", items: results.albums.slice(0, 4) },
    { title: "Playlists", items: results.playlists.slice(0, 4) },
  ].filter(group => group.items.length > 0) : [];
  const hiddenNote = hiddenExplicitNote(results, search.allowExplicit);

  return (
    <Panel>
      <form
        role="search"
        onSubmit={event => { event.preventDefault(); search.search(); }}
        className="flex items-center gap-3 rounded-2xl border-2 border-border bg-background px-4 focus-within:border-primary"
      >
        <Search className="h-7 w-7 shrink-0 text-muted-foreground" />
        <input
          ref={input}
          type="search"
          inputMode="search"
          enterKeyHint="search"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          maxLength={search.maxLength}
          value={search.query}
          onChange={event => search.setQuery(event.target.value)}
          placeholder="Search songs, artists, albums"
          aria-label="Search Spotify"
          disabled={disabled}
          className="min-h-16 min-w-0 flex-1 bg-transparent text-2xl font-semibold text-foreground outline-none placeholder:text-muted-foreground/70 [&::-webkit-search-cancel-button]:hidden"
        />
        {search.loading && <Loader2 className="h-7 w-7 shrink-0 animate-spin text-muted-foreground" />}
        {search.query && !search.loading && (
          <button type="button" aria-label="Clear search" onClick={() => { search.clear(); input.current?.focus(); }} className="flex h-12 w-12 shrink-0 items-center justify-center rounded-full active:bg-muted">
            <X className="h-7 w-7" />
          </button>
        )}
      </form>

      {(playError ?? search.message) && (
        <p role="alert" className="mt-4 rounded-2xl bg-destructive/10 px-5 py-3 text-lg font-semibold text-destructive">{playError ?? search.message}</p>
      )}
      {search.empty && !search.loading && (
        <p className="mt-4 text-xl text-muted-foreground">
          Nothing found for "{search.query.trim()}".{hiddenNote ? " Explicit songs are hidden." : ""}
        </p>
      )}
      {groups.length > 0 && (
        <div className="mt-5 space-y-5">
          {groups.map(group => (
            <div key={group.title}>
              <h3 className="mb-2 text-base font-bold uppercase tracking-[0.12em] text-muted-foreground">{group.title}</h3>
              <ul className={group.title === "Songs" ? "space-y-2" : "grid grid-cols-2 gap-3"}>
                {group.items.map(result => (
                  <li key={`${result.type}:${result.id}`}>
                    <ResultButton
                      result={result}
                      disabled={disabled || playing !== null}
                      playing={playing === `${result.type}:${result.id}`}
                      onPlay={() => void play(result)}
                    />
                  </li>
                ))}
              </ul>
            </div>
          ))}
          {hiddenNote && <p className="text-lg text-muted-foreground">{hiddenNote}</p>}
        </div>
      )}
    </Panel>
  );
}

export function MusicTab({ webPlayback }: { webPlayback?: WebPlayback | null } = {}) {
  const [state, setState] = useState<MusicState | null>(null);
  const [offline, setOffline] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [volume, setVolume] = useState<number | null>(null);
  const [pickingSpeaker, setPickingSpeaker] = useState(false);
  const draggingVolume = useRef(false);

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

  // `showError` puts a failure somewhere else than the player's note (the search panel's).
  const send = useCallback(async (action: string, body: object = {}, showError: (message: string) => void = setNote): Promise<boolean> => {
    setBusy(action);
    setNote(null);
    try {
      const response = await fetch(`/api/kiosk/music/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const answer = await response.json().catch(() => null) as { ok?: boolean; error?: string } | null;
      if (!response.ok || answer?.ok !== true) {
        showError(answer?.error ?? "Spotify isn't available right now.");
        return false;
      }
      return true;
    } catch {
      showError("No connection. Try again in a moment.");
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
      ? <Panel><p className="py-3 text-xl text-muted-foreground">Spotify isn't available right now.</p></Panel>
      : <Panel><Loader2 className="h-8 w-8 animate-spin text-muted-foreground" /></Panel>;
  }

  if (state.problem && BLOCKING.has(state.problem)) {
    return (
      <Panel className="flex flex-col items-center gap-4 py-12 text-center">
        <Music className="h-14 w-14 text-muted-foreground" />
        <p className="max-w-lg text-2xl font-semibold text-foreground">{state.message}</p>
      </Panel>
    );
  }

  const speakers = state.speakers;
  const activeSpeaker = nowPlaying?.speaker ?? speakers.find(speaker => speaker.isActive) ?? null;
  const targetSpeaker = activeSpeaker ?? speakers[0] ?? null;
  // Spotify down or rate-limited: say so, and don't offer controls that can't work.
  const outage = state.problem !== null || offline;
  const noSpeakers = !outage && speakers.length === 0;
  const canVolume = !outage && !!activeSpeaker?.supportsVolume && volume !== null;

  const playPlaylist = (playlist: MusicPlaylist) => {
    if (!targetSpeaker) { setNote("No speakers are on. Open Spotify on a speaker or phone first."); return; }
    void send("play", { playlistId: playlist.id, deviceId: activeSpeaker ? null : targetSpeaker.id });
  };

  const playResult = async (result: MusicSearchResult, showError: (message: string) => void): Promise<boolean> => {
    if (!targetSpeaker) { showError("No speakers are on. Open Spotify on a speaker or phone first."); return false; }
    return send("play-item", { type: result.type, id: result.id, deviceId: activeSpeaker ? null : targetSpeaker.id }, showError);
  };

  const setVolumeTo = (percent: number) => {
    const clamped = Math.max(0, Math.min(100, Math.round(percent)));
    setVolume(clamped);
    void send("volume", { percent: clamped });
  };

  return (
    <div className="space-y-5">
      {outage && (
        <p className="rounded-2xl bg-amber-100 px-5 py-3 text-xl font-semibold text-amber-900 dark:bg-amber-500/20 dark:text-amber-200">
          {offline ? "Spotify isn't available right now." : state.message}
        </p>
      )}

      <SearchPanel disabled={outage || noSpeakers} onPlay={playResult} />

      <Panel>
        <div className="flex items-center gap-6">
          <div className="flex h-44 w-44 shrink-0 items-center justify-center overflow-hidden rounded-3xl bg-muted shadow-md">
            {nowPlaying?.imageUrl
              ? <img src={nowPlaying.imageUrl} alt="" className="h-full w-full object-cover" referrerPolicy="no-referrer" />
              : <Music className="h-16 w-16 text-muted-foreground" />}
          </div>
          <div className="min-w-0 flex-1">
            <p className="line-clamp-2 font-serif text-4xl font-bold leading-tight text-foreground">
              {nowPlaying ? nowPlaying.title : outage ? "Can't see what's playing" : "Nothing playing"}
            </p>
            <p className="mt-2 truncate text-2xl font-semibold text-muted-foreground">
              {nowPlaying ? nowPlaying.subtitle : outage ? "Try again in a moment." : noSpeakers ? "Open Spotify on a speaker or phone first." : "Pick a playlist below to start."}
            </p>
            {nowPlaying?.durationMs && progress !== null ? (
              <div className="mt-4">
                <div className="h-2.5 overflow-hidden rounded-full bg-muted">
                  <div className="h-full rounded-full bg-primary" style={{ width: `${Math.min(100, (progress / nowPlaying.durationMs) * 100)}%` }} />
                </div>
                <div className="mt-1.5 flex justify-between text-base font-semibold tabular-nums text-muted-foreground">
                  <span>{clockOf(progress)}</span><span>{clockOf(nowPlaying.durationMs)}</span>
                </div>
              </div>
            ) : null}
          </div>
        </div>

        <div className="mt-6 flex items-center justify-center gap-8">
          <RoundButton label="Previous" onClick={() => void send("previous")} disabled={outage || !nowPlaying || busy !== null}>
            <SkipBack className="h-9 w-9" />
          </RoundButton>
          <RoundButton
            big
            label={nowPlaying?.isPlaying ? "Pause" : "Play"}
            onClick={() => {
              if (nowPlaying?.isPlaying) {
                setState(current => current && current.nowPlaying ? { ...current, nowPlaying: { ...current.nowPlaying, isPlaying: false } } : current);
                void send("pause");
              } else {
                if (!targetSpeaker) { setNote("No speakers are on. Open Spotify on a speaker or phone first."); return; }
                setState(current => current && current.nowPlaying ? { ...current, nowPlaying: { ...current.nowPlaying, isPlaying: true } } : current);
                void send("play", { deviceId: activeSpeaker ? null : targetSpeaker.id });
              }
            }}
            disabled={outage || noSpeakers || busy !== null}
          >
            {busy === "play" || busy === "pause"
              ? <Loader2 className="h-12 w-12 animate-spin" />
              : nowPlaying?.isPlaying ? <Pause className="h-12 w-12" fill="currentColor" /> : <Play className="ml-1.5 h-12 w-12" fill="currentColor" />}
          </RoundButton>
          <RoundButton label="Next" onClick={() => void send("next")} disabled={outage || !nowPlaying || !nowPlaying.canSkip || busy !== null}>
            <SkipForward className="h-9 w-9" />
          </RoundButton>
        </div>

        {canVolume && (
          <div className="mt-6 flex items-center gap-4">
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
            <span className="w-14 text-right text-xl font-bold tabular-nums text-muted-foreground">{volume}</span>
          </div>
        )}

        <button
          type="button"
          onClick={() => setPickingSpeaker(open => !open)}
          disabled={outage}
          aria-expanded={pickingSpeaker && !outage}
          className="mt-5 flex min-h-14 w-full items-center gap-3 rounded-2xl bg-muted/60 px-5 text-left text-xl font-semibold active:bg-muted disabled:opacity-60"
        >
          {(() => { const Icon = speakerIcon(activeSpeaker?.type ?? "speaker"); return <Icon className="h-7 w-7 shrink-0 text-primary" />; })()}
          <span className="flex-1 truncate">
            {outage ? "Can't reach Spotify right now" : activeSpeaker ? <>Playing on <strong>{activeSpeaker.name}</strong></> : speakers.length ? "Choose a speaker" : "No speakers are on"}
          </span>
          {!outage && <span className="text-base font-bold text-primary">{pickingSpeaker ? "Close" : "Change"}</span>}
        </button>

        {webPlayback && !outage && (
          <PlayHereButton web={webPlayback} playingHere={!!webPlayback.deviceId && activeSpeaker?.id === webPlayback.deviceId} onPlayed={() => void load()} />
        )}

        {pickingSpeaker && !outage && (
          <ul className="mt-3 space-y-2">
            {speakers.length === 0 && (
              <li className="px-2 py-3 text-lg text-muted-foreground">Open Spotify on a speaker, TV or phone and it will show up here.</li>
            )}
            {speakers.map(speaker => {
              const Icon = speakerIcon(speaker.type);
              const current = speaker.id === activeSpeaker?.id;
              return (
                <li key={speaker.id}>
                  <button
                    type="button"
                    disabled={busy !== null}
                    onClick={async () => {
                      if (current) { setPickingSpeaker(false); return; }
                      if (await send("transfer", { deviceId: speaker.id })) setPickingSpeaker(false);
                    }}
                    className={`flex min-h-16 w-full items-center gap-4 rounded-2xl border-2 px-5 text-left text-xl font-semibold ${current ? "border-primary bg-primary/10" : "border-border active:bg-muted"}`}
                  >
                    <Icon className="h-7 w-7 shrink-0 text-muted-foreground" />
                    <span className="flex-1 truncate">{speaker.name}</span>
                    {busy === "transfer" ? null : current && <Check className="h-7 w-7 text-primary" />}
                  </button>
                </li>
              );
            })}
          </ul>
        )}

        {note && <p role="alert" className="mt-4 rounded-2xl bg-destructive/10 px-5 py-3 text-lg font-semibold text-destructive">{note}</p>}
      </Panel>

      <Panel>
        <Heading Icon={ListMusic}>Playlists</Heading>
        {state.playlists.length === 0 ? (
          <p className="py-3 text-xl text-muted-foreground">{outage ? "Playlists will be back when Spotify is." : "No playlists yet."}</p>
        ) : (
          <ul className="grid grid-cols-2 gap-3">
            {state.playlists.map(playlist => (
              <li key={playlist.id}>
                <button
                  type="button"
                  disabled={outage || busy !== null}
                  onClick={() => playPlaylist(playlist)}
                  className="flex min-h-20 w-full items-center gap-4 rounded-2xl border border-border/70 bg-background p-2 pr-4 text-left active:bg-muted disabled:opacity-60"
                >
                  <span className="flex h-16 w-16 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-muted">
                    {playlist.imageUrl
                      ? <img src={playlist.imageUrl} alt="" className="h-full w-full object-cover" referrerPolicy="no-referrer" loading="lazy" />
                      : <ListMusic className="h-7 w-7 text-muted-foreground" />}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="line-clamp-2 text-lg font-bold leading-snug text-foreground">{playlist.name}</span>
                    {playlist.trackCount !== null && <span className="text-base text-muted-foreground">{playlist.trackCount} songs</span>}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}
