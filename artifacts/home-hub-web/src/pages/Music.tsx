import { useEffect, useMemo, useRef, useState } from "react";
import { Bone, PageSkeleton, RowBones } from "@/components/brand/PageSkeleton";
import { Link } from "wouter";
import { Check, Laptop, ListMusic, Loader2, Music as MusicIcon, Pause, Play, SkipBack, SkipForward, Speaker, Volume2 } from "lucide-react";
import { useMusic, NOTHING_PLAYING, type Playlist, type SpeakerInfo } from "@/components/music/MusicContext";
import { Artwork, IconButton, SearchField, SearchResults } from "@/components/music/MusicPlayer";
import { useMusicSearch, type MusicSearchResult } from "@/components/music/useMusicSearch";
import { DEVICE_NAME } from "@/components/music/useWebPlayback";
import { settingsLink } from "@/lib/settingsLinks";

// The app's Music page: the wall screen's Music tab for the signed-in app.
// Now playing, one list of places (Sonos rooms, Everywhere, other Spotify
// speakers, this computer), search and the household's playlists. It shares
// the music bar's player (MusicProvider in Shell), so nothing stops when you
// leave the page. Everything goes through /api/spotify/player/*.

interface Room { id: string; name: string }
type Place =
  | { key: "current"; name: string }
  | { key: "here"; name: string }
  | { key: string; name: string; roomIds: string[] }
  | { key: string; name: string; deviceId: string; type: string };

const ROOMS_POLL_MS = 30_000;
const LAST_PLACE_KEY = "homehub.app.music.place";

/** "Kitchen + 1" (a Sonos group in Spotify) is the Kitchen room. */
function placeName(name: string): string {
  return name.replace(/\s*\+\s*\d+\s*$/, "").trim().toLowerCase();
}

function placesFrom(rooms: Room[], speakers: SpeakerInfo[], hereDeviceId: string | null): Place[] {
  const roomPlaces: Place[] = rooms.map(room => ({ key: `room:${room.id}`, name: room.name, roomIds: [room.id] }));
  if (rooms.length > 1) roomPlaces.unshift({ key: "everywhere", name: "Everywhere", roomIds: rooms.map(room => room.id) });
  const roomNames = new Set(rooms.map(room => placeName(room.name)));
  const others: Place[] = speakers
    .filter(speaker => speaker.id !== hereDeviceId && !roomNames.has(placeName(speaker.name)))
    .map(speaker => ({ key: `device:${speaker.id}`, name: speaker.name, deviceId: speaker.id, type: speaker.type }));
  return [...roomPlaces, ...others];
}

function readLastPlace(): string | null {
  try { return window.localStorage.getItem(LAST_PLACE_KEY); } catch { return null; }
}
function rememberPlace(key: string): void {
  try { window.localStorage.setItem(LAST_PLACE_KEY, key); } catch { /* private mode */ }
}

function useRooms(enabled: boolean): Room[] {
  const [rooms, setRooms] = useState<Room[]>([]);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    const load = async () => {
      try {
        const response = await fetch("/api/spotify/player/rooms", { cache: "no-store" });
        if (!response.ok) return;
        const body = await response.json() as { rooms?: Room[] };
        if (!cancelled) setRooms(Array.isArray(body.rooms) ? body.rooms : []);
      } catch {
        // Keep what we had.
      }
    };
    void load();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, ROOMS_POLL_MS);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [enabled]);
  return rooms;
}

function SectionTitle({ icon: Icon, children }: { icon: typeof MusicIcon; children: React.ReactNode }) {
  return (
    <h2 className="mb-2 flex items-center gap-2 text-xs font-bold uppercase tracking-wide text-muted-foreground">
      <Icon className="h-3.5 w-3.5" /> {children}
    </h2>
  );
}

export default function MusicPage() {
  const music = useMusic();
  const ready = !!music?.visible && !!music.state;
  const rooms = useRooms(ready);
  const search = useMusicSearch("/api/spotify/player/search");
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [chosen, setChosen] = useState<string | null>(() => readLastPlace());

  const places = useMemo(
    () => (music?.state && !music.outage ? placesFrom(rooms, music.state.speakers, music.web.deviceId) : []),
    [rooms, music?.state, music?.outage, music?.web.deviceId],
  );

  const header = (
    <div>
      <h1 className="flex items-center gap-3 font-serif text-3xl font-bold text-foreground sm:text-4xl">
        <MusicIcon className="h-8 w-8 text-primary" /> Music
      </h1>
      <p className="mt-2 text-lg text-muted-foreground">The household's Spotify, on any speaker in the house.</p>
    </div>
  );

  if (!music) {
    return (
      <div className="space-y-5">
        {header}
        <p className="rounded-2xl border border-dashed border-border bg-card p-8 text-center text-muted-foreground">Music is for parents' accounts.</p>
      </div>
    );
  }

  if (!ready || !music.state) {
    const notSetUp = music.state !== null || music.forbidden;
    return (
      <div className="space-y-5">
        {header}
        {notSetUp ? (
          <div className="rounded-2xl border border-dashed border-border bg-card px-6 py-12 text-center">
            <MusicIcon className="mx-auto mb-3 h-10 w-10 text-muted-foreground/50" />
            <p className="font-serif text-xl font-bold text-foreground">Spotify isn't connected yet</p>
            <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">
              {music.canManageSpotify ? "Connect the household's Spotify in Settings → Music." : "A household admin can connect Spotify in Settings."}
            </p>
            {music.canManageSpotify && (
              <Link href={settingsLink("music", "spotify")} className="mt-4 inline-flex min-h-10 items-center rounded-xl bg-primary px-4 text-sm font-bold text-primary-foreground hover:bg-primary/90">Open Settings</Link>
            )}
          </div>
        ) : (
          <PageSkeleton label="Loading music…">
            <div className="flex items-center gap-4 rounded-2xl border border-border bg-card p-4 shadow-sm">
              <Bone className="h-20 w-20 shrink-0 rounded-xl" />
              <div className="min-w-0 flex-1 space-y-2"><Bone className="h-4 w-2/3" /><Bone className="h-3 w-1/3" /></div>
            </div>
            <RowBones rows={4} />
          </PageSkeleton>
        )}
      </div>
    );
  }

  const {
    state, nowPlaying, activeSpeaker, playingHere, reconnect, outage, controlsOff, canVolume, volume, setVolume, setVolumeTo,
    canPlayHere, canStartHere, web, busy, send, playHere, alert, title, subtitle, setNote,
  } = music;

  // Where the next thing plays: what's playing now, else the place picked last, else the only one.
  const placeList: Place[] = [
    ...(activeSpeaker ? [{ key: "current" as const, name: playingHere ? "This computer" : activeSpeaker.name }] : []),
    ...places,
    ...(canStartHere && !playingHere ? [{ key: "here" as const, name: "This computer" }] : []),
  ];
  const selected = placeList.find(place => place.key === chosen)
    ?? placeList.find(place => place.key === "current")
    ?? (placeList.length === 1 ? placeList[0] : null);
  const choose = (place: Place) => { setChosen(place.key); if (place.key !== "current") rememberPlace(place.key); };

  /** Plays on the selected place: the current speaker, Sonos rooms, a Spotify speaker or this computer. */
  const playAt = (action: "play" | "play-item", body: object): Promise<boolean> => {
    if (!selected) { setNote(NOTHING_PLAYING); return Promise.resolve(false); }
    if (selected.key === "here") return playHere(action, body);
    if (selected.key === "current") return send(action, body);
    if ("roomIds" in selected) return send(action, { ...body, roomIds: selected.roomIds });
    if ("deviceId" in selected) return send(action, { ...body, deviceId: selected.deviceId });
    return send(action, body);
  };
  const playPlaylist = (playlist: Playlist) => void playAt("play", { playlistId: playlist.id });
  const playResult = (result: MusicSearchResult) => playAt("play-item", { type: result.type, id: result.id });
  const onPlayButton = () => {
    if (nowPlaying?.isPlaying) { void send("pause"); return; }
    if (selected && selected.key !== "current") { void playAt("play", {}); return; }
    music.togglePlay();
  };

  const searching = !reconnect && !outage && search.query.trim().length > 0;
  const playIcon = busy === "play" || busy === "pause" || web.status === "starting"
    ? <Loader2 className="h-5 w-5 animate-spin" />
    : nowPlaying?.isPlaying ? <Pause className="h-5 w-5" fill="currentColor" /> : <Play className="ml-0.5 h-5 w-5" fill="currentColor" />;

  return (
    <div className="space-y-5">
      {header}

      <div className="grid gap-5 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
        {/* Now playing and places */}
        <div className="space-y-5">
          <section className="rounded-2xl border border-border bg-card p-5 shadow-sm" aria-label="Now playing">
            <div className="flex items-center gap-4">
              <Artwork url={nowPlaying?.imageUrl} className="h-20 w-20 rounded-xl sm:h-24 sm:w-24" />
              <div className="min-w-0 flex-1">
                <p className="line-clamp-2 text-lg font-bold leading-snug text-foreground">{title}</p>
                <p className="truncate text-sm text-muted-foreground">{subtitle}</p>
                {!reconnect && !outage && (
                  <p className="mt-1 flex items-center gap-1.5 truncate text-xs text-muted-foreground">
                    {playingHere ? <Laptop className="h-3.5 w-3.5 shrink-0" /> : <Speaker className="h-3.5 w-3.5 shrink-0" />}
                    <span className="truncate">{playingHere ? "Playing on this computer" : activeSpeaker ? `On ${activeSpeaker.name}` : "No speaker playing"}</span>
                  </p>
                )}
              </div>
            </div>
            <div className="mt-4 flex items-center justify-center gap-3">
              <IconButton size="lg" label="Previous" onClick={() => void send("previous")} disabled={controlsOff || !nowPlaying}><SkipBack className="h-5 w-5" /></IconButton>
              <button
                type="button"
                aria-label={nowPlaying?.isPlaying ? "Pause" : "Play"}
                onClick={onPlayButton}
                disabled={controlsOff || (!nowPlaying && !selected)}
                className="flex h-14 w-14 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-md transition-colors hover:bg-primary/90 disabled:opacity-35"
              >
                {playIcon}
              </button>
              <IconButton size="lg" label="Next" onClick={() => void send("next")} disabled={controlsOff || !nowPlaying || !nowPlaying.canSkip}><SkipForward className="h-5 w-5" /></IconButton>
            </div>
            {canVolume && (
              <label className="mt-4 flex items-center gap-3">
                <Volume2 className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <input
                  type="range" min={0} max={100} value={volume ?? 0} aria-label="Volume"
                  onChange={event => setVolume(Number(event.target.value))}
                  onPointerUp={event => setVolumeTo(Number((event.target as HTMLInputElement).value))}
                  onKeyUp={event => setVolumeTo(Number((event.target as HTMLInputElement).value))}
                  style={{ background: `linear-gradient(to right, hsl(var(--primary)) ${volume ?? 0}%, hsl(var(--muted)) ${volume ?? 0}%)` }}
                  className="h-1.5 min-w-0 flex-1 cursor-pointer appearance-none rounded-full [&::-moz-range-thumb]:h-4 [&::-moz-range-thumb]:w-4 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-0 [&::-moz-range-thumb]:bg-primary [&::-webkit-slider-thumb]:h-4 [&::-webkit-slider-thumb]:w-4 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-primary"
                />
              </label>
            )}
            {web.autoplayBlocked && (
              <button type="button" onClick={() => void web.allowSound()} className="mt-4 w-full rounded-lg bg-amber-500/15 px-3 py-2 text-sm font-bold text-amber-800 hover:bg-amber-500/25 dark:text-amber-300">
                Your browser paused the sound. Click to hear it.
              </button>
            )}
            {reconnect && music.canManageSpotify && (
              <Link href={settingsLink("music", "spotify")} className="mt-4 block text-sm font-semibold text-primary hover:underline">Reconnect Spotify in Settings</Link>
            )}
            {canPlayHere && !state.playerReady && !reconnect && !outage && (
              <p className="mt-4 text-xs text-muted-foreground">
                {music.canManageSpotify
                  ? <><Link href={settingsLink("music", "spotify")} className="font-semibold text-primary hover:underline">Reconnect Spotify</Link> to play on this computer.</>
                  : "Reconnect Spotify to play on this computer (a household admin can, in Settings)."}
              </p>
            )}
            {alert && <p role="alert" className="mt-3 text-sm font-semibold text-destructive">{alert}</p>}
          </section>

          {!reconnect && !outage && (
            <section className="rounded-2xl border border-border bg-card p-5 shadow-sm" aria-label="Places">
              <SectionTitle icon={Speaker}>Play on</SectionTitle>
              {placeList.length === 0 ? (
                <p className="text-sm text-muted-foreground">No speakers are on. Open Spotify on a speaker or phone, and it'll show up here.</p>
              ) : (
                <ul className="grid gap-1.5 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2" role="radiogroup" aria-label="Where music plays">
                  {placeList.map(place => {
                    const isSelected = selected?.key === place.key;
                    const Icon = place.key === "here" ? Laptop : Speaker;
                    return (
                      <li key={place.key} className={place.key === "current" ? "sm:col-span-2 lg:col-span-1 xl:col-span-2" : undefined}>
                        <button
                          type="button"
                          role="radio"
                          aria-checked={isSelected}
                          onClick={() => choose(place)}
                          className={`flex min-h-11 w-full items-center gap-2.5 rounded-xl border px-3 py-2 text-left text-sm transition-colors ${
                            isSelected ? "border-primary/40 bg-primary/10 font-bold text-primary" : "border-border bg-background font-medium text-foreground hover:bg-muted"
                          }`}
                        >
                          <Icon className="h-4 w-4 shrink-0" />
                          <span className="min-w-0 flex-1 truncate">
                            {place.key === "current" ? `Where it's playing · ${place.name}` : place.name}
                          </span>
                          {isSelected && <Check className="h-4 w-4 shrink-0" />}
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
              {canStartHere && !playingHere && (
                <p className="mt-2 text-[11px] text-muted-foreground">This computer shows in Spotify as "{DEVICE_NAME}".</p>
              )}
            </section>
          )}
        </div>

        {/* Search and playlists */}
        {!reconnect && !outage && (
          <div className="space-y-5">
            <section className="rounded-2xl border border-border bg-card p-5 shadow-sm" aria-label="Search">
              <SearchField search={search} inputRef={searchInputRef} disabled={false} />
              {searching && (
                <div className="mt-3">
                  <SearchResults search={search} disabled={controlsOff} onPlay={playResult} />
                </div>
              )}
            </section>

            {state.playlists.length > 0 && (
              <section className="rounded-2xl border border-border bg-card p-5 shadow-sm" aria-label="Playlists">
                <SectionTitle icon={ListMusic}>Playlists</SectionTitle>
                <ul className="grid gap-2 sm:grid-cols-2">
                  {state.playlists.map(playlist => (
                    <li key={playlist.id}>
                      <button
                        type="button"
                        disabled={controlsOff}
                        onClick={() => playPlaylist(playlist)}
                        className="flex min-h-14 w-full items-center gap-3 rounded-xl border border-border bg-background p-2 text-left transition-colors hover:border-primary/30 hover:bg-muted disabled:opacity-50"
                      >
                        <span className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-muted">
                          {playlist.imageUrl
                            ? <img src={playlist.imageUrl} alt="" className="h-full w-full object-cover" referrerPolicy="no-referrer" loading="lazy" />
                            : <ListMusic className="h-5 w-5 text-muted-foreground" />}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-semibold text-foreground">{playlist.name}</span>
                          {playlist.trackCount !== null && <span className="block text-xs text-muted-foreground">{playlist.trackCount} songs</span>}
                        </span>
                        <Play className="h-4 w-4 shrink-0 text-muted-foreground" />
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
