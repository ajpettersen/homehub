import { useCallback, useEffect, useRef, useState } from "react";

// Spotify's Web Playback SDK: turns this browser tab into a Spotify Connect
// device ("HomeHub on this computer"), so music comes out of the computer's
// own speakers. Desktop browsers only. Loaded only when someone asks to play
// here, never on page load. The access token comes from the signed-in
// /api/spotify/player/token route; the refresh token never leaves the server.

const SDK_URL = "https://sdk.scdn.co/spotify-player.js";
export const DEVICE_NAME = "HomeHub on this computer";

interface SpotifySdkError { message: string }
interface SpotifySdkPlayer {
  connect(): Promise<boolean>;
  disconnect(): void;
  activateElement(): Promise<void>;
  resume(): Promise<void>;
  addListener(event: "ready" | "not_ready", cb: (data: { device_id: string }) => void): boolean;
  addListener(event: "initialization_error" | "authentication_error" | "account_error" | "playback_error", cb: (error: SpotifySdkError) => void): boolean;
  addListener(event: "autoplay_failed", cb: () => void): boolean;
  addListener(event: "player_state_changed", cb: (state: unknown) => void): boolean;
}
interface SpotifySdk {
  Player: new (options: { name: string; getOAuthToken: (cb: (token: string) => void) => void; volume?: number }) => SpotifySdkPlayer;
}
declare global {
  interface Window {
    Spotify?: SpotifySdk;
    onSpotifyWebPlaybackSDKReady?: () => void;
  }
}

/**
 * True for a desktop browser the SDK can play in. Phones and tablets (touch
 * as the main pointer, including iPads that call themselves Macs) are out,
 * and so is any browser without encrypted media (EME), which Spotify needs.
 */
export function canPlayInThisBrowser(): boolean {
  if (typeof window === "undefined") return false;
  const ua = navigator.userAgent;
  const iPadAsMac = /Macintosh/.test(ua) && navigator.maxTouchPoints > 1;
  if (/Android|iPhone|iPad|iPod|Mobile|Silk|Kindle/i.test(ua) || iPadAsMac) return false;
  if (!window.matchMedia?.("(hover: hover) and (pointer: fine)").matches) return false;
  return window.isSecureContext && typeof navigator.requestMediaKeySystemAccess === "function";
}

let sdkPromise: Promise<SpotifySdk> | null = null;
/** Set after Spotify rejects a token, so the next request asks the server for a fresh one. */
let tokenWasRejected = false;
/**
 * The SDK asks for a token several times at once when it starts. Share one
 * request, and reuse the token until a minute before it expires, so normal
 * use stays far below the server's limit. Kept in memory only.
 */
let cachedToken: { token: string; expiresAt: number } | null = null;
let tokenRequest: Promise<{ token: string | null; problem: string | null }> | null = null;

function fetchPlayerToken(): Promise<{ token: string | null; problem: string | null }> {
  if (!tokenWasRejected && cachedToken && cachedToken.expiresAt - 60_000 > Date.now()) {
    return Promise.resolve({ token: cachedToken.token, problem: null });
  }
  if (tokenRequest) return tokenRequest;
  const stale = tokenWasRejected;
  tokenWasRejected = false;
  cachedToken = null;
  tokenRequest = (async () => {
    try {
      const response = await fetch("/api/spotify/player/token", {
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ stale }),
      });
      const body = await response.json().catch(() => null) as { accessToken?: string; expiresInSeconds?: number; problem?: string } | null;
      if (response.ok && body?.accessToken) {
        cachedToken = { token: body.accessToken, expiresAt: Date.now() + (body.expiresInSeconds ?? 0) * 1000 };
        return { token: body.accessToken, problem: null };
      }
      return { token: null, problem: body?.problem ?? "unavailable" };
    } catch {
      return { token: null, problem: "unavailable" };
    } finally {
      tokenRequest = null;
    }
  })();
  return tokenRequest;
}
function loadSdk(): Promise<SpotifySdk> {
  if (window.Spotify) return Promise.resolve(window.Spotify);
  if (sdkPromise) return sdkPromise;
  sdkPromise = new Promise<SpotifySdk>((resolve, reject) => {
    const timer = window.setTimeout(() => { sdkPromise = null; reject(new Error("timeout")); }, 15_000);
    window.onSpotifyWebPlaybackSDKReady = () => {
      window.clearTimeout(timer);
      if (window.Spotify) resolve(window.Spotify); else reject(new Error("missing"));
    };
    const script = document.createElement("script");
    script.src = SDK_URL;
    script.async = true;
    script.onerror = () => { window.clearTimeout(timer); sdkPromise = null; script.remove(); reject(new Error("load")); };
    document.head.appendChild(script);
  });
  return sdkPromise;
}

export type WebPlaybackProblem = "unsupported" | "premium" | "reconnect" | "rejected" | "playback" | "unavailable";

export const WEB_PLAYBACK_MESSAGES: Record<WebPlaybackProblem, string> = {
  unsupported: "This browser can't play Spotify. Try Chrome, Edge, Firefox or Safari on a computer.",
  premium: "Playing on this computer needs Spotify Premium, and the connected account doesn't have it.",
  reconnect: "Reconnect Spotify to play on this computer. A household admin can do that in Settings → Music → Spotify.",
  rejected: "Spotify didn't accept this computer. Try again; if it keeps happening, reconnect Spotify in Settings → Music → Spotify.",
  playback: "Spotify couldn't play that here. Try again.",
  unavailable: "Couldn't start Spotify on this computer. Try again in a moment.",
};

export interface WebPlayback {
  status: "off" | "starting" | "ready";
  deviceId: string | null;
  problem: WebPlaybackProblem | null;
  /** The browser blocked sound until a click on the page. */
  autoplayBlocked: boolean;
  /** Starts the player (if needed) and resolves to this computer's device id. Call from a click. */
  start(): Promise<string | null>;
  /** Clears an autoplay block. Call from a click. */
  allowSound(): Promise<void>;
}

export function useWebPlayback(onStateChange: () => void): WebPlayback {
  const [status, setStatus] = useState<WebPlayback["status"]>("off");
  const [deviceId, setDeviceId] = useState<string | null>(null);
  const [problem, setProblem] = useState<WebPlaybackProblem | null>(null);
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const playerRef = useRef<SpotifySdkPlayer | null>(null);
  const readyRef = useRef<Promise<string | null> | null>(null);
  const onStateChangeRef = useRef(onStateChange);
  onStateChangeRef.current = onStateChange;

  useEffect(() => () => { playerRef.current?.disconnect(); }, []);

  const start = useCallback(async (): Promise<string | null> => {
    setProblem(null);
    if (playerRef.current && readyRef.current) {
      // Inside the click: lets sound start without a second click.
      await playerRef.current.activateElement().catch(() => undefined);
      return readyRef.current;
    }
    setStatus("starting");
    let sdk: SpotifySdk;
    try {
      sdk = await loadSdk();
    } catch {
      setStatus("off");
      setProblem("unavailable");
      return null;
    }
    const player = new sdk.Player({
      name: DEVICE_NAME,
      volume: 0.6,
      getOAuthToken: cb => {
        void fetchPlayerToken().then(({ token, problem }) => {
          if (token) { cb(token); return; }
          setProblem(problem === "player_scopes" || problem === "reconnect" ? "reconnect" : "unavailable");
        });
      },
    });
    playerRef.current = player;
    readyRef.current = new Promise<string | null>(resolve => {
      const fail = (kind: WebPlaybackProblem) => {
        setProblem(kind);
        setStatus("off");
        player.disconnect();
        playerRef.current = null;
        readyRef.current = null;
        resolve(null);
      };
      player.addListener("ready", ({ device_id }) => { setDeviceId(device_id); setStatus("ready"); resolve(device_id); });
      player.addListener("not_ready", () => { setDeviceId(null); setStatus("starting"); });
      player.addListener("initialization_error", () => fail("unsupported"));
      // Usually a token Spotify dropped early; the server says if the login itself needs reconnecting.
      player.addListener("authentication_error", () => { tokenWasRejected = true; cachedToken = null; fail("rejected"); });
      player.addListener("account_error", () => fail("premium"));
      player.addListener("playback_error", () => setProblem("playback"));
      player.addListener("autoplay_failed", () => setAutoplayBlocked(true));
      player.addListener("player_state_changed", () => onStateChangeRef.current());
      window.setTimeout(() => resolve(null), 20_000);
    });
    // Must happen during the click, or the browser keeps the sound off.
    await player.activateElement().catch(() => undefined);
    const connected = await player.connect().catch(() => false);
    if (!connected) {
      playerRef.current = null;
      readyRef.current = null;
      setStatus("off");
      setProblem(current => current ?? "unavailable");
      return null;
    }
    return readyRef.current;
  }, []);

  const allowSound = useCallback(async () => {
    const player = playerRef.current;
    if (!player) return;
    await player.activateElement().catch(() => undefined);
    await player.resume().catch(() => undefined);
    setAutoplayBlocked(false);
  }, []);

  return { status, deviceId, problem, autoplayBlocked, start, allowSound };
}
