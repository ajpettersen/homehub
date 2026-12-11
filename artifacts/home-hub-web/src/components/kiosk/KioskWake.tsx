import { useEffect, useRef, useState } from "react";
import { kioskMakingSound, playChime } from "@/lib/kioskAudio";

// The wake word: the wall screen listens for the name a parent set in
// Settings → Voice, entirely on the tablet (sherpa-onnx keyword spotting in a
// worker, files in public/kiosk-wake/). No audio leaves the tablet until the
// name is heard; then the ordinary Talk flow starts, with all its limits.
// While Talk, an alarm or the screen's own voice is going, audio isn't even
// handed to the listener.

export type WakeStatus =
  | { kind: "off" }
  | { kind: "quiet"; name: string }
  | { kind: "starting"; name: string }
  | { kind: "listening"; name: string }
  | { kind: "paused"; name: string }
  | { kind: "error"; name: string; message: string };

interface WakeConfig {
  enabled: boolean;
  name: string | null;
  keywords: string | null;
  quietStart: string | null;
  quietEnd: string | null;
}

const ASSET_BASE = `${import.meta.env.BASE_URL}kiosk-wake/`;
const CONFIG_EVERY_MS = 5 * 60_000;
/** After a wake, ignore the name for a moment (the Talk sheet and chime are starting). */
const WAKE_COOLDOWN_MS = 2_500;
const RETRY_MIN_MS = 5_000;
const RETRY_MAX_MS = 5 * 60_000;
/**
 * Too many wakes (a TV saying something like the name) pause listening, so
 * false wakes can't use up the day's Talk budget and a tap still works.
 */
const WAKE_BURST = 6;
const WAKE_BURST_WINDOW_MS = 10 * 60_000;
const WAKE_BURST_PAUSE_MS = 15 * 60_000;

function minutesOf(clock: string): number {
  const [hours, minutes] = clock.split(":").map(Number);
  return hours * 60 + minutes;
}

/** Inside the nightly quiet hours (which may run past midnight)? */
export function inQuietHours(start: string | null, end: string | null, now: Date): boolean {
  if (!start || !end) return false;
  const at = now.getHours() * 60 + now.getMinutes();
  const from = minutesOf(start);
  const to = minutesOf(end);
  return from < to ? at >= from && at < to : at >= from || at < to;
}

/**
 * Is this the wall tablet? A browser signed in to HomeHub normally never
 * listens, so a parent's laptop showing the wall screen doesn't. But the wall
 * tablet is often paired through a HomeHub sign-in and stays signed in, so it
 * listens anyway when it is:
 * - the installed Wall Screen app (fullscreen, or launched with ?app=wall), or
 * - a touchscreen tablet: touch is its main input, it can't hover, and it is
 *   tablet-sized (at least 600 px on its short side), so not a phone or laptop.
 */
export function isWallTablet(): boolean {
  try {
    if (new URLSearchParams(window.location.search).get("app") === "wall") sessionStorage.setItem("homehub-wall-app", "1");
    if (sessionStorage.getItem("homehub-wall-app") === "1") return true;
    if (window.matchMedia("(display-mode: fullscreen)").matches) return true;
    const touchOnly = window.matchMedia("(pointer: coarse) and (hover: none)").matches;
    const shortSide = Math.min(window.screen.width, window.screen.height);
    return touchOnly && shortSide >= 600;
  } catch {
    return false;
  }
}

/**
 * Listens for the wake name and calls `onWake` when it's heard.
 * `busy` pauses listening (Talk is open, or the screen is otherwise occupied).
 */
export function useWakeWord({ busy, onWake }: { busy: boolean; onWake: () => void }): WakeStatus {
  const [config, setConfig] = useState<WakeConfig | null>(null);
  const [visible, setVisible] = useState(() => document.visibilityState === "visible");
  const [quiet, setQuiet] = useState(false);
  const [running, setRunning] = useState<"starting" | "listening" | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Audio is still paused until someone taps the screen. */
  const [locked, setLocked] = useState(false);
  const [attempt, setAttempt] = useState(0);
  /** Failures in a row, for the back-off. */
  const failures = useRef(0);
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const wakeRef = useRef(onWake);
  wakeRef.current = onWake;
  /** When recent wakes happened, for the burst pause. */
  const recentWakes = useRef<number[]>([]);
  const [pausedUntil, setPausedUntil] = useState(0);
  /**
   * Whether this browser is signed in to HomeHub (a parent's computer). The
   * wall screen never is; only the wall screen listens. Unknown until checked.
   */
  const [signedIn, setSignedIn] = useState<boolean | null>(null);
  const [installedApp] = useState(isWallTablet);

  // What to listen for. Rechecked every few minutes, so Settings changes arrive without a reload.
  useEffect(() => {
    let stopped = false;
    const load = async () => {
      try {
        const session = await fetch("/api/auth/session", { credentials: "include", cache: "no-store" })
          .then(response => (response.ok ? response.json() as Promise<{ signedIn?: boolean }> : { signedIn: false }));
        if (!stopped) setSignedIn(session.signedIn === true);
      } catch {
        // Offline: keep what we had.
      }
      try {
        const response = await fetch("/api/kiosk/voice/wake", { cache: "no-store" });
        if (!response.ok) return;
        const next = (await response.json()) as WakeConfig;
        if (!stopped) setConfig(current => (JSON.stringify(current) === JSON.stringify(next) ? current : next));
      } catch {
        // Offline: keep what we had.
      }
    };
    void load();
    const timer = window.setInterval(load, CONFIG_EVERY_MS);
    return () => { stopped = true; window.clearInterval(timer); };
  }, []);

  useEffect(() => {
    const update = () => setVisible(document.visibilityState === "visible");
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);

  useEffect(() => {
    const check = () => setQuiet(inQuietHours(config?.quietStart ?? null, config?.quietEnd ?? null, new Date()));
    check();
    const timer = window.setInterval(check, 30_000);
    return () => window.clearInterval(timer);
  }, [config?.quietStart, config?.quietEnd]);

  useEffect(() => {
    if (pausedUntil <= Date.now()) return;
    const timer = window.setTimeout(() => setPausedUntil(0), pausedUntil - Date.now());
    return () => window.clearTimeout(timer);
  }, [pausedUntil]);

  const keywords = config?.enabled ? config.keywords : null;
  const shouldListen = keywords !== null && visible && !quiet && (signedIn === false || (signedIn === true && installedApp)) && pausedUntil === 0;

  useEffect(() => {
    if (!shouldListen || !keywords) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof AudioWorkletNode === "undefined" || typeof Worker === "undefined") {
      setError("This browser can't listen for a wake name.");
      return;
    }
    let stopped = false;
    let retryTimer: number | null = null;
    let media: MediaStream | null = null;
    let context: AudioContext | null = null;
    let worker: Worker | null = null;
    let quietUntil = 0;
    let removeTapListener = () => {};

    const teardown = () => {
      removeTapListener();
      if (context) context.onstatechange = null;
      media?.getTracks().forEach(track => { track.onended = null; track.stop(); });
      media = null;
      void context?.close().catch(() => undefined);
      context = null;
      worker?.terminate();
      worker = null;
    };
    const fail = (message: string) => {
      if (stopped) return;
      teardown();
      setRunning(null);
      setError(message);
      // Try again later, waiting longer each time (the microphone may come back).
      const wait = Math.min(RETRY_MAX_MS, RETRY_MIN_MS * 2 ** Math.min(failures.current, 6));
      failures.current += 1;
      retryTimer = window.setTimeout(() => setAttempt(n => n + 1), wait);
    };

    setRunning("starting");
    setError(null);
    (async () => {
      try {
        media = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
      } catch {
        fail("The microphone isn't available.");
        return;
      }
      if (stopped) { teardown(); return; }
      for (const track of media.getAudioTracks()) track.onended = () => fail("The microphone stopped.");

      worker = new Worker(`${ASSET_BASE}worker.js`);
      worker.onerror = () => fail("The wake-word listener stopped.");
      worker.onmessage = event => {
        const message = event.data as { type: string; message?: string; load?: number };
        if (message.type === "ready") {
          setRunning("listening");
          setError(null);
          failures.current = 0;
        } else if (message.type === "error") {
          fail(message.message ?? "The wake-word listener stopped.");
        } else if (message.type === "stats" && typeof message.load === "number") {
          // How hard the tablet works to listen (share of one core), for tuning.
          (window as unknown as { __homehubWakeLoad?: number }).__homehubWakeLoad = message.load;
        } else if (message.type === "wake") {
          if (busyRef.current || kioskMakingSound() || Date.now() < quietUntil) return;
          quietUntil = Date.now() + WAKE_COOLDOWN_MS;
          const now = Date.now();
          recentWakes.current = [...recentWakes.current.filter(at => now - at < WAKE_BURST_WINDOW_MS), now];
          if (recentWakes.current.length >= WAKE_BURST) {
            recentWakes.current = [];
            setPausedUntil(now + WAKE_BURST_PAUSE_MS);
          }
          void playChime("wake");
          wakeRef.current();
        }
      };
      worker.postMessage({ type: "keywords", keywords });

      // Capture runs at the microphone's own rate; the worker brings it down to 16 kHz.
      context = new AudioContext();
      try {
        await context.audioWorklet.addModule(`${ASSET_BASE}capture.js`);
      } catch {
        fail("The wake-word listener couldn't start.");
        return;
      }
      if (stopped || !context || !media) return;
      const source = context.createMediaStreamSource(media);
      const node = new AudioWorkletNode(context, "homehub-wake-capture");
      const rate = context.sampleRate;
      let wasPaused = false;
      node.port.onmessage = event => {
        // Not even handed to the listener while Talk, an alarm or the screen's voice is going.
        const paused = busyRef.current || kioskMakingSound();
        if (paused) { wasPaused = true; return; }
        if (wasPaused) { worker?.postMessage({ type: "reset" }); wasPaused = false; }
        const samples = event.data as Float32Array;
        worker?.postMessage({ type: "audio", samples, rate }, [samples.buffer]);
      };
      source.connect(node);
      // A worklet only runs when connected onward; a silent gain keeps it out of the speakers.
      const mute = context.createGain();
      mute.gain.value = 0;
      node.connect(mute).connect(context.destination);
      // Until the page is tapped once, browsers keep audio paused (Fully Kiosk's
      // autoplay setting avoids that). Say so, and start on the first tap.
      const live = context;
      const showState = () => setLocked(live.state !== "running");
      live.onstatechange = showState;
      showState();
      if (live.state !== "running") {
        void live.resume().catch(() => undefined);
        const resume = () => void live.resume().catch(() => undefined);
        document.addEventListener("pointerdown", resume);
        removeTapListener = () => document.removeEventListener("pointerdown", resume);
      }
    })();

    return () => {
      stopped = true;
      if (retryTimer !== null) window.clearTimeout(retryTimer);
      teardown();
      setRunning(null);
      setLocked(false);
    };
    // `attempt` restarts it after a failure.
  }, [shouldListen, keywords, attempt]);

  if (!config?.enabled || !config.name || (signedIn === true && !installedApp)) return { kind: "off" };
  const name = config.name;
  if (pausedUntil > 0) return { kind: "error", name, message: "Paused for 15 minutes: it woke too often. Tap Talk instead." };
  if (quiet) return { kind: "quiet", name };
  if (error) return { kind: "error", name, message: error };
  if (locked && running === "listening") return { kind: "error", name, message: "Tap the screen once so it can listen." };
  if (busy && running === "listening") return { kind: "paused", name };
  if (running === "listening") return { kind: "listening", name };
  return { kind: "starting", name };
}

/** What the wake state is, in words (also added to the Talk button's label). */
export function wakeLabel(status: WakeStatus): string | null {
  if (status.kind === "off") return null;
  return (status.kind === "listening" ? `Listening for “${status.name}”`
      : status.kind === "paused" ? `Listening for “${status.name}” after this`
      : status.kind === "quiet" ? `Not listening for “${status.name}” (quiet hours)`
      : status.kind === "error" ? `Not listening for “${status.name}”: ${status.message}`
      : `Getting ready to listen for “${status.name}”`);
}

/** A small, calm sign that the screen is listening for its name. */
export function WakeIndicator({ status, compact = false }: { status: WakeStatus; compact?: boolean }) {
  if (status.kind === "off") return null;
  const label = wakeLabel(status) ?? "";
  const dot =
    status.kind === "listening" ? "bg-emerald-400"
      : status.kind === "error" ? "bg-amber-400"
      : "bg-white/50";
  return (
    <span
      aria-hidden
      title={label}
      className={`pointer-events-none absolute right-3 top-3 ${compact ? "h-2.5 w-2.5" : "h-3 w-3"} rounded-full ring-2 ring-white/70 ${dot}`}
    />
  );
}
