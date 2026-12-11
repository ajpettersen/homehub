import { createContext, useCallback, useContext, useEffect, useState } from "react";
import { WEB_PLAYBACK_MESSAGES, canPlayInThisBrowser, useWebPlayback } from "./useWebPlayback";
import type { MusicSearchResult } from "./useMusicSearch";

// The household's Spotify for the signed-in app, shared by the music bar
// (MusicPlayer) and the Music page. MusicProvider is mounted once in Shell,
// so "Play on this computer" (one Web Playback SDK player) keeps playing
// while you move between pages. Everything goes through the signed-in
// /api/spotify/player routes, like the wall screen's own /api/kiosk/music.

export interface SpeakerInfo { id: string; name: string; type: string; isActive: boolean; volumePercent: number | null; supportsVolume: boolean }
export interface NowPlaying {
  isPlaying: boolean; title: string; subtitle: string; imageUrl: string | null; speaker: SpeakerInfo | null; canSkip: boolean;
}
export interface Playlist { id: string; name: string; imageUrl: string | null; trackCount: number | null }
export interface PlayerState {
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
export const NOTHING_PLAYING = "Nothing is playing anywhere. Open Spotify on a speaker or phone first.";

function useMusicController(enabled: boolean, canManageSpotify: boolean) {
  const [state, setState] = useState<PlayerState | null>(null);
  const [forbidden, setForbidden] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [volume, setVolume] = useState<number | null>(null);
  // Phones and tablets can't play here, but they can still work the speakers.
  const [canPlayHere] = useState(canPlayInThisBrowser);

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
    if (!enabled) return;
    void load();
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") void load(); }, POLL_MS);
    return () => window.clearInterval(timer);
  }, [enabled, load]);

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

  const visible = !forbidden && state !== null && !(state.problem && HIDDEN.has(state.problem));
  const nowPlaying = state?.nowPlaying ?? null;
  const activeSpeaker = nowPlaying?.speaker ?? state?.speakers.find(speaker => speaker.isActive) ?? null;
  const playingHere = !!web.deviceId && activeSpeaker?.id === web.deviceId;
  const reconnect = state?.problem === "reconnect";
  const outage = !!state?.problem && !reconnect;
  const controlsOff = reconnect || outage || busy !== null;
  const canVolume = !controlsOff && !!activeSpeaker?.supportsVolume && volume !== null;
  const webMessage = web.problem ? WEB_PLAYBACK_MESSAGES[web.problem] : null;
  const canStartHere = canPlayHere && !!state?.playerReady;
  const alert = note ?? webMessage;

  const title = reconnect ? "Spotify needs reconnecting" : outage ? "Can't reach Spotify" : nowPlaying ? nowPlaying.title : "Nothing playing";
  const subtitle = reconnect || outage
    ? state?.message ?? null
    : nowPlaying ? nowPlaying.subtitle : canStartHere ? "Pick a playlist or play here" : "Pick a playlist";
  const whereLabel = playingHere ? "This computer" : activeSpeaker ? activeSpeaker.name : "No speaker playing";

  /** Starts this computer's player, then plays something on it (or moves what's playing here). */
  const playHere = async (action: "transfer" | "play" | "play-item" = "transfer", body: object = {}): Promise<boolean> => {
    setNote(null);
    const deviceId = await web.start();
    if (!deviceId) return false;
    return send(action, { ...body, deviceId });
  };

  const playPlaylist = (playlist: Playlist) => {
    if (activeSpeaker) { void send("play", { playlistId: playlist.id }); return; }
    if (canStartHere) { void playHere("play", { playlistId: playlist.id }); return; }
    setNote(NOTHING_PLAYING);
  };

  const playResult = async (result: MusicSearchResult): Promise<boolean> => {
    const body = { type: result.type, id: result.id };
    if (activeSpeaker) return send("play-item", body);
    if (canStartHere) return playHere("play-item", body);
    setNote(NOTHING_PLAYING);
    return false;
  };

  const setVolumeTo = (percent: number) => {
    const clamped = Math.max(0, Math.min(100, Math.round(percent)));
    setVolume(clamped);
    void send("volume", { percent: clamped });
  };

  const togglePlay = () => {
    if (nowPlaying?.isPlaying) {
      setState(current => current?.nowPlaying ? { ...current, nowPlaying: { ...current.nowPlaying, isPlaying: false } } : current);
      void send("pause");
    } else if (activeSpeaker) {
      setState(current => current?.nowPlaying ? { ...current, nowPlaying: { ...current.nowPlaying, isPlaying: true } } : current);
      void send("play");
    } else {
      void playHere();
    }
  };

  const playDisabled = controlsOff || (!nowPlaying && !activeSpeaker && !canStartHere);

  return {
    canManageSpotify, state, forbidden, visible, busy, note, setNote, volume, setVolume, setVolumeTo, canPlayHere, web, load, send,
    nowPlaying, activeSpeaker, playingHere, reconnect, outage, controlsOff, canVolume, webMessage, canStartHere, alert,
    title, subtitle, whereLabel, playHere, playPlaylist, playResult, togglePlay, playDisabled,
  };
}

export type MusicController = ReturnType<typeof useMusicController>;

const MusicContext = createContext<MusicController | null>(null);

/**
 * Always mounted (so the page under it never remounts when the account
 * loads); it only polls Spotify when `enabled`: adults linked to a parent record.
 */
export function MusicProvider({ enabled, canManageSpotify, children }: { enabled: boolean; canManageSpotify: boolean; children: React.ReactNode }) {
  const controller = useMusicController(enabled, canManageSpotify);
  return <MusicContext.Provider value={enabled ? controller : null}>{children}</MusicContext.Provider>;
}

/** The household's music, or null outside MusicProvider (accounts that can't use Spotify). */
export function useMusic(): MusicController | null {
  return useContext(MusicContext);
}
