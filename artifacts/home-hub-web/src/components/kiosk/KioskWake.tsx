import { useEffect, useMemo, useRef, useState } from "react";
import { kioskChiming, kioskRingingOrChiming, kioskSpeakingText, playChime } from "@/lib/kioskAudio";
import { setListenedName } from "@/lib/kioskWakeName";
import { wakeNote } from "@/lib/kioskWakeNote";
import { VOICE_WAKES_OFF_MS, keepWakePause, onFalseWake, pauseLeftMs, voicesOffDue, wakeHeard, wakePauseDue, wakePausedUntil } from "@/lib/kioskWakeBurst";
import { kioskPinPadOpen } from "@/lib/kioskPinPads";
import { micStopped, noteChunkGap, noteMicSettings, noteTaughtVoices, noteWakeHeard, noteWakeLoad, prepareClipEncoding, pushMicChunk, openMicrophone } from "@/lib/kioskMic";
import { noteWakeSpeaker } from "@/lib/kioskWakeSpeaker";
import { gameCuePlaying, gameHypePlaying, stopGameHype } from "./kioskGameHypePlayer";

// The wake word: the wall screen listens for the name a parent set in
// Settings → Voice, entirely on the tablet (sherpa-onnx keyword spotting in a
// worker, files in public/kiosk-wake/). No audio leaves the tablet until the
// name is heard; then the ordinary Talk flow starts, with all its limits.
// While Talk or a chime is going, audio isn't even handed to the listener; it
// listens through the screen's own voice (the name interrupts it) and through
// a ringing timer's alarm (the name or a plain "stop" ends it).

export type WakeStatus =
  | { kind: "off" }
  | { kind: "quiet"; name: string }
  | { kind: "starting"; name: string }
  | { kind: "listening"; name: string }
  | { kind: "paused"; name: string }
  | {
      kind: "error"; name: string; message: string;
      /** Paused after too many wakes: listening comes back by itself at this time (ms). */
      resumesAt?: number;
      /** The microphone or listener failed: the next try by itself (ms). */
      retryAt?: number;
      /** Start the listener again now (only after a failure that may have cleared). */
      retry?: () => void;
    };

interface WakeConfig {
  enabled: boolean;
  name: string | null;
  keywords: string | null;
  /** "Stop" and "turn it off", labelled STOP: the page acts on them only while a timer rings. */
  stopKeywords?: string | null;
  /** How far the listener may lift quiet speech (1 = not at all; "eager" sensitivity sends more). */
  lift?: number;
  /** The spotter's search width (8 unless the eager setting sends more). */
  paths?: number;
  /** Taught voices (Settings → Voice): per person, each recording's numbers. A second way to hear the name. */
  voices?: number[][][][];
  /** Each taught person's opaque key, in the same order (no names or ids): the listener says whose voice it most likely was. */
  voiceKeys?: string[];
  quietStart: string | null;
  quietEnd: string | null;
}

const ASSET_BASE = `${import.meta.env.BASE_URL}kiosk-wake/`;
/** Changes when the listening files do (vite.config.ts), so a cached copy is never a day behind. worker.js passes it on to voices.js. */
const ASSET_VERSION = `?v=${import.meta.env.VITE_KIOSK_WAKE_VERSION}`;
const CONFIG_EVERY_MS = 5 * 60_000;
/** After a wake, ignore the name for a moment (the Talk sheet and chime are starting). */
const WAKE_COOLDOWN_MS = 2_500;
const RETRY_MIN_MS = 5_000;
const RETRY_MAX_MS = 5 * 60_000;
/** How long the amber dot's note stays after a new reason starts or an empty spot is tapped. */
const NOTE_SHOW_MS = 8_000;
/**
 * Too many false wakes (a TV saying something like the name) pause
 * listening, so they can't use up the day's Talk budget; a tap still works.
 * Only false wakes count (lib/kioskWakeBurst.ts), so a family talking to
 * Homie never trips it; 20 wakes of any kind in 10 minutes still do.
 * Three false wakes by taught voices turn just those off for an hour.
 */
const WAKE_BURST = 6;
const WAKE_BURST_WINDOW_MS = 10 * 60_000;
const WAKE_BURST_PAUSE_MS = 15 * 60_000;
/**
 * "Eager" (the server sends a lift above 1) wakes on name-like TV 3–18 times
 * as often, and talk after a false wake is transcribed like any request, so
 * its rule is tighter: 4 wakes in 10 minutes pause it for 30. That holds a
 * TV playing all evening to about 6 wakes an hour.
 */
const EAGER_WAKE_BURST = 4;
const EAGER_WAKE_BURST_PAUSE_MS = 30 * 60_000;

function minutesOf(clock: string): number {
  const [hours, minutes] = clock.split(":").map(Number);
  return hours * 60 + minutes;
}

/**
 * Dev builds only: `window.__kioskFakeWake = "<reason>"` shows the amber dot
 * and its note with that reason (a Try again button too), so layouts can be
 * checked without a broken microphone. Production builds drop it.
 */
export function withFakeWake(status: WakeStatus): WakeStatus {
  if (!import.meta.env.DEV) return status;
  const fake = (window as unknown as { __kioskFakeWake?: string }).__kioskFakeWake;
  return fake ? { kind: "error", name: "Homie", message: fake, retry: () => {} } : status;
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
 * Listens for the wake name and calls `onWake` when it's heard.
 * `busy` pauses listening (Talk is open, or the screen is otherwise occupied).
 */
/** After a failed settings check (not paired yet, offline, a 5xx), try again sooner than the regular recheck. */
const CONFIG_RETRY_MIN_MS = 10_000;
const CONFIG_RETRY_MAX_MS = 2 * 60_000;

export function useWakeWord({ busy, onWake, paired = true, ringing = false, onStop }: {
  busy: boolean;
  onWake: () => void;
  /**
   * A timer is ringing: the listener keeps hearing through the alarm (only
   * chimes pause it), the name still wakes (the page hushes the alarm and
   * opens Talk), and a plain "stop" or "turn it off" calls `onStop`.
   */
  ringing?: boolean;
  /** "Stop" heard while a timer rings (no name needed). */
  onStop?: () => void;
  /**
   * Whether the screen is paired (the summary loaded). The settings are asked
   * for again the moment it becomes true: a screen paired without a reload
   * (the Android app's first run) got a 401 at start and would otherwise
   * wait for the regular recheck.
   */
  paired?: boolean;
}): WakeStatus {
  const [config, setConfig] = useState<WakeConfig | null>(null);
  const [visible, setVisible] = useState(() => document.visibilityState === "visible");
  const [quiet, setQuiet] = useState(false);
  const [running, setRunning] = useState<"starting" | "listening" | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** Audio is still paused until someone taps the screen. */
  const [locked, setLocked] = useState(false);
  const [attempt, setAttempt] = useState(0);
  /** When the next try after a failure happens by itself. */
  const [retryAt, setRetryAt] = useState(0);
  /** Failures in a row, for the back-off. */
  const failures = useRef(0);
  const busyRef = useRef(busy);
  busyRef.current = busy;
  // Asked at the moment a sound or a "heard it" arrives, not only at the page's last render:
  // a PIN pad pauses it from the instant it mounts (lib/kioskPinPads.ts).
  const pausedForPage = () => busyRef.current || kioskPinPadOpen();
  const wakeRef = useRef(onWake);
  wakeRef.current = onWake;
  const ringingRef = useRef(ringing);
  ringingRef.current = ringing;
  const stopRef = useRef(onStop);
  stopRef.current = onStop;
  const nameRef = useRef<string | null>(null);
  // Both pauses outlast a reload (lib/kioskWakeBurst.ts keeps them): a new version mustn't start the wakes again.
  const [pausedUntil, setPausedUntil] = useState(() => wakePausedUntil("all"));
  /** Until then taught voices don't wake it; the keyword listener still does. */
  const [voicesOffUntil, setVoicesOffUntil] = useState(() => wakePausedUntil("voices"));
  const voicesOff = useRef(voicesOffUntil > 0);
  voicesOff.current = voicesOffUntil > 0;
  const workerRef = useRef<Worker | null>(null);
  const pauseFor = (ms: number) => {
    const until = Date.now() + ms;
    keepWakePause("all", until);
    setPausedUntil(until);
  };
  /** The latest wake's lift (above 1 is Eager, with the tighter burst rule). */
  const burstLift = useRef(1);
  useEffect(() => onFalseWake(() => {
    if (!voicesOff.current && voicesOffDue(WAKE_BURST_WINDOW_MS)) {
      const until = Date.now() + VOICE_WAKES_OFF_MS;
      keepWakePause("voices", until);
      setVoicesOffUntil(until);
    }
    const eager = burstLift.current > 1;
    if (wakePauseDue(eager ? EAGER_WAKE_BURST : WAKE_BURST, WAKE_BURST_WINDOW_MS)) pauseFor(eager ? EAGER_WAKE_BURST_PAUSE_MS : WAKE_BURST_PAUSE_MS);
  }), []);

  // What to listen for. Rechecked every few minutes, so Settings changes
  // arrive without a reload; a failed check (401 before pairing, offline, a
  // server error) is retried sooner, backing off, keeping what we had.
  useEffect(() => {
    if (!paired) return;
    let stopped = false;
    let timer: number | null = null;
    let misses = 0;
    const load = async () => {
      let ok = false;
      try {
        const response = await fetch("/api/kiosk/voice/wake", { cache: "no-store" });
        if (response.ok) {
          const next = (await response.json()) as WakeConfig;
          if (!stopped) setConfig(current => (JSON.stringify(current) === JSON.stringify(next) ? current : next));
          ok = true;
        }
      } catch {
        // Offline: keep what we had.
      }
      if (stopped) return;
      misses = ok ? 0 : misses + 1;
      const wait = ok ? CONFIG_EVERY_MS : Math.min(CONFIG_RETRY_MAX_MS, CONFIG_RETRY_MIN_MS * 2 ** (misses - 1));
      timer = window.setTimeout(() => void load(), wait);
    };
    void load();
    return () => { stopped = true; if (timer !== null) window.clearTimeout(timer); };
  }, [paired]);

  // Shows played over the speakers leave this name out (lib/kioskWakeName.ts).
  const heardName = config?.enabled ? config.name : null;
  useEffect(() => { setListenedName(heardName); return () => setListenedName(null); }, [heardName]);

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
    const left = pauseLeftMs(pausedUntil);
    if (left === null) return;
    const timer = window.setTimeout(() => setPausedUntil(0), left);
    return () => window.clearTimeout(timer);
  }, [pausedUntil]);
  useEffect(() => {
    workerRef.current?.postMessage({ type: "voices", off: voicesOffUntil > 0 });
    const left = pauseLeftMs(voicesOffUntil);
    if (left === null) return;
    const timer = window.setTimeout(() => setVoicesOffUntil(0), left);
    return () => window.clearTimeout(timer);
  }, [voicesOffUntil]);

  // The name's lines plus "stop" (heard only while a timer rings), one spotter for both.
  const keywords = config?.enabled && config.keywords ? (config.stopKeywords ? `${config.keywords}\n${config.stopKeywords}` : config.keywords) : null;
  const lift = config?.enabled && typeof config.lift === "number" ? config.lift : 1;
  const paths = config?.enabled && typeof config.paths === "number" ? config.paths : 8;
  // As text, so the listener restarts only when the voices really change (the settings are re-read every 5 minutes).
  const voicesText = useMemo(() => (config?.enabled && Array.isArray(config.voices) && config.voices.length
    ? JSON.stringify({ voices: config.voices, keys: Array.isArray(config.voiceKeys) ? config.voiceKeys : [] })
    : ""), [config]);
  nameRef.current = config?.name ?? null;
  const mentionsName = (line: string) => {
    const last = nameRef.current?.toLowerCase().split(/\s+/).filter(Boolean).pop();
    return !!last && line.toLowerCase().includes(last);
  };
  const shouldListen = keywords !== null && visible && !quiet && pausedUntil === 0;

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
      micStopped();
      removeTapListener();
      if (context) context.onstatechange = null;
      media?.getTracks().forEach(track => { track.onended = null; track.stop(); });
      media = null;
      void context?.close().catch(() => undefined);
      context = null;
      worker?.terminate();
      if (workerRef.current === worker) workerRef.current = null;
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
      setRetryAt(Date.now() + wait);
      retryTimer = window.setTimeout(() => setAttempt(n => n + 1), wait);
    };

    setRunning("starting");
    setError(null);
    (async () => {
      try {
        media = await openMicrophone();
      } catch {
        fail("The microphone isn't available.");
        return;
      }
      if (stopped) { teardown(); return; }
      for (const track of media.getAudioTracks()) track.onended = () => fail("The microphone stopped.");

      worker = new Worker(`${ASSET_BASE}worker.js${ASSET_VERSION}`);
      workerRef.current = worker;
      worker.onerror = () => fail("The wake-word listener stopped.");
      worker.onmessage = event => {
        const message = event.data as { type: string; message?: string; load?: number; at?: number; lagMs?: number; gapMs?: number; via?: string; speaker?: unknown; voiceFit?: unknown };
        if (message.type === "ready") {
          setRunning("listening");
          setError(null);
          failures.current = 0;
        } else if (message.type === "error") {
          fail(message.message ?? "The wake-word listener stopped.");
        } else if (message.type === "stats" && typeof message.load === "number") {
          // How hard the tablet works to listen (share of one core), for tuning.
          (window as unknown as { __homehubWakeLoad?: number }).__homehubWakeLoad = message.load;
          noteWakeLoad(message.load, typeof message.gapMs === "number" ? message.gapMs : null);
        } else if (message.type === "stop") {
          // "Stop" means something only while a timer rings or the game hype plays (kioskGameHypePlayer.ts);
          // otherwise it's ignored (and never counts as a wake).
          if (pausedForPage() || Date.now() < quietUntil) return;
          if (ringingRef.current) {
            quietUntil = Date.now() + WAKE_COOLDOWN_MS;
            stopRef.current?.();
          } else if (gameHypePlaying()) {
            quietUntil = Date.now() + WAKE_COOLDOWN_MS;
            stopGameHype();
          }
        } else if (message.type === "wake") {
          if (pausedForPage() || (ringingRef.current ? kioskChiming() : kioskRingingOrChiming()) || Date.now() < quietUntil) return;
          // A drum, horn or buzzer of the game hype isn't its name ("stop" above still works through them).
          if (gameCuePlaying()) return;
          const byVoice = message.via === "voice";
          // Sent just before it was told the taught voices are off.
          if (byVoice && voicesOff.current) return;
          quietUntil = Date.now() + WAKE_COOLDOWN_MS;
          wakeHeard(Date.now(), byVoice);
          // The backstop (lib/kioskWakeBurst.ts: so many wakes of any kind) is checked on every wake.
          if (wakePauseDue(Number.POSITIVE_INFINITY, WAKE_BURST_WINDOW_MS)) pauseFor(WAKE_BURST_PAUSE_MS);
          // Checked once Talk says how this wake went (a false one may tip it).
          burstLift.current = lift;
          // Chime first, before anything else happens.
          const heardAt = performance.now();
          void playChime("wake");
          noteWakeHeard(heardAt, typeof message.lagMs === "number" ? message.lagMs : typeof message.at === "number" ? heardAt - message.at : null, byVoice);
          // Whose taught voice it most likely was (an opaque key), for this wake's Talk turn only.
          noteWakeSpeaker(heardAt, message.speaker, message.voiceFit);
          wakeRef.current();
        }
      };
      const taught = voicesText ? JSON.parse(voicesText) as { voices: number[][][][]; keys: string[] } : { voices: [], keys: [] };
      noteTaughtVoices(taught.voices.length);
      worker.postMessage({ type: "keywords", keywords, lift, paths, voices: taught.voices, voiceKeys: taught.keys, voicesOff: voicesOff.current });

      // Capture runs at the microphone's own rate; the worker brings it down to 16 kHz.
      context = new AudioContext();
      try {
        await context.audioWorklet.addModule(`${ASSET_BASE}capture.js${ASSET_VERSION}`);
      } catch {
        fail("The wake-word listener couldn't start.");
        return;
      }
      if (stopped || !context || !media) return;
      const source = context.createMediaStreamSource(media);
      const node = new AudioWorkletNode(context, "homehub-wake-capture");
      const rate = context.sampleRate;
      noteMicSettings(media.getAudioTracks()[0], rate);
      prepareClipEncoding(rate);
      // The audio thread hands chunks straight to the worker (capture.js), so
      // nothing the page does can hold the listener up; the page only says
      // when to skip them. If that can't be set up, chunks go through here.
      let viaPage = false;
      try {
        if (!worker) throw new Error("no listener");
        const line = new MessageChannel();
        worker.postMessage({ type: "listener", port: line.port1, rate }, [line.port1]);
        node.port.postMessage({ type: "listener", port: line.port2 }, [line.port2]);
      } catch {
        viaPage = true;
      }
      let wasPaused = false;
      let lastPiece = 0;
      node.port.onmessage = event => {
        const arrived = performance.now();
        if (lastPiece) noteChunkGap(arrived - lastPiece);
        lastPiece = arrived;
        // Not even handed to the listener while Talk is recording or an alarm or
        // chime is going. It does listen while the screen talks, so its name
        // interrupts (unless the line being said has the name in it).
        const saying = kioskSpeakingText();
        // While a timer rings, its alarm doesn't pause it: "stop" and the name are heard over it.
        const paused = pausedForPage() || (ringingRef.current ? kioskChiming() : kioskRingingOrChiming()) || (saying !== null && mentionsName(saying));
        const samples = event.data as Float32Array;
        // Talk records from this same sound (lib/kioskMic.ts), even while the listener itself is paused.
        pushMicChunk(samples, rate);
        if (!viaPage) {
          if (paused !== wasPaused) worker?.postMessage({ type: "pause", paused });
          wasPaused = paused;
          return;
        }
        if (paused) { wasPaused = true; return; }
        if (wasPaused) { worker?.postMessage({ type: "reset" }); wasPaused = false; }
        worker?.postMessage({ type: "audio", samples, rate, at: performance.now() }, [samples.buffer]);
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
  }, [shouldListen, keywords, lift, paths, voicesText, attempt]);

  if (!config?.enabled || !config.name) return { kind: "off" };
  const name = config.name;
  if (pausedUntil > 0) return { kind: "error", name, message: "It woke too often. Tap Talk instead.", resumesAt: pausedUntil };
  if (quiet) return { kind: "quiet", name };
  if (error) {
    // "This browser can't…" never gets better by trying again.
    const canRetry = shouldListen && running === null && retryAt > 0;
    return canRetry
      ? { kind: "error", name, message: error, retryAt, retry: () => { setRetryAt(0); setAttempt(n => n + 1); } }
      : { kind: "error", name, message: error };
  }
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

/**
 * A small, calm sign that the screen is listening for its name, and when it
 * can't (amber), a short line above the Talk button saying why, plus "Try
 * again" after a failure. Drawn beside the Talk button, not inside it.
 */
export function WakeIndicator({ status, compact = false, onNoteSpace }: {
  status: WakeStatus;
  compact?: boolean;
  /**
   * The note's height while it shows (0 once it has faded), so the page can
   * make room above the bar and the note never covers a card.
   */
  onNoteSpace?: (px: number) => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  const counting = status.kind === "error" && !!(status.resumesAt || status.retryAt);
  useEffect(() => {
    if (!counting) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [counting]);
  // The note shows for a few seconds when a new reason starts, then fades,
  // leaving the amber dot; while it shows, the page above the bar makes room
  // for it (onNoteSpace), so it never sits over a card or its buttons. A tap on an empty part of the screen (not a
  // button) shows it again; using the screen's controls never does, so it
  // can't land under a finger mid-use. Retries that fail the same way don't
  // bring it back until listening has worked once.
  const reason = status.kind === "error" ? status.message : "";
  const [noteShown, setNoteShown] = useState(false);
  const hideTimer = useRef<number | undefined>(undefined);
  const lastShown = useRef("");
  const listeningNow = status.kind === "listening";
  useEffect(() => { if (listeningNow) lastShown.current = ""; }, [listeningNow]);
  useEffect(() => {
    if (!reason) { setNoteShown(false); return; }
    const show = () => {
      setNoteShown(true);
      window.clearTimeout(hideTimer.current);
      hideTimer.current = window.setTimeout(() => setNoteShown(false), NOTE_SHOW_MS);
    };
    if (reason !== lastShown.current) { lastShown.current = reason; show(); }
    const onTap = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (!target?.closest?.("button, a, input, textarea, select, [role=button]")) show();
    };
    window.addEventListener("pointerdown", onTap, { capture: true });
    return () => {
      window.removeEventListener("pointerdown", onTap, { capture: true });
      window.clearTimeout(hideTimer.current);
    };
  }, [reason]);
  const noteRef = useRef<HTMLDivElement>(null);
  const spaceRef = useRef(onNoteSpace);
  spaceRef.current = onNoteSpace;
  const note = wakeNote(status, now);
  const noteUp = noteShown && !!note && status.kind !== "off";
  useEffect(() => {
    if (!noteUp) {
      // After the fade (duration-500), so it never fades over a card coming back into place.
      const timer = window.setTimeout(() => spaceRef.current?.(0), 500);
      return () => window.clearTimeout(timer);
    }
    const element = noteRef.current;
    if (!element) return;
    const report = () => spaceRef.current?.(element.offsetHeight);
    report();
    const observer = new ResizeObserver(report);
    observer.observe(element);
    return () => observer.disconnect();
  }, [noteUp]);
  useEffect(() => () => spaceRef.current?.(0), []);
  if (status.kind === "off") return null;
  const label = wakeLabel(status) ?? "";
  const dot =
    status.kind === "listening" ? "bg-emerald-400"
      : status.kind === "error" ? "bg-amber-400"
      : "bg-white/50";
  return (
    <>
      <span
        aria-hidden
        title={label}
        className={`pointer-events-none absolute right-3 top-3 ${compact ? "h-2.5 w-2.5" : "h-3 w-3"} rounded-full ring-2 ring-white/70 ${dot}`}
      />
      {note && (
        <div
          ref={noteRef}
          role="status"
          aria-hidden={!noteShown}
          data-kiosk-wake-note=""
          className={`pointer-events-none absolute bottom-full right-0 z-10 mb-2 flex w-max max-w-[min(22rem,80vw)] items-center gap-2 rounded-2xl bg-amber-50/95 py-1.5 pl-3 pr-1.5 text-sm leading-snug text-amber-950 shadow-md ring-1 ring-amber-300/70 backdrop-blur transition-opacity duration-500 dark:bg-amber-950/90 dark:text-amber-50 dark:ring-amber-700/60 ${noteShown ? "opacity-100" : "opacity-0"}`}
        >
          <span className="min-w-0 break-words py-1">{note}</span>
          {status.kind === "error" && status.retry && (
            <button
              type="button"
              onClick={status.retry}
              tabIndex={noteShown ? 0 : -1}
              // 40px to look at, 48px to hit (the extra stays inside the note's padding).
              className={`relative min-h-10 shrink-0 rounded-xl bg-amber-500 px-3 text-sm font-semibold text-amber-950 before:absolute before:-inset-1 before:content-[''] active:bg-amber-600 ${noteShown ? "pointer-events-auto" : ""}`}
            >
              Try again
            </button>
          )}
        </div>
      )}
    </>
  );
}
