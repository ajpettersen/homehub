import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, Loader2, Mic, MicOff, RotateCcw, Square, X } from "lucide-react";
import { kioskAudioLocked, speak, stopSpeaking } from "@/lib/kioskAudio";
import type { KioskTimer } from "@/components/kiosk/KioskTimers";

// Tap-to-talk for the wall screen. The microphone is opened only after a tap
// and closed as soon as the clip is done (at most 10 seconds), so audio never
// leaves the tablet otherwise. The clip goes to /api/kiosk/voice/transcribe,
// what was heard is shown, and only then is it sent to /api/kiosk/voice/command,
// which can do just the few things the wall screen allows.

const MAX_RECORD_MS = 10_000;
/**
 * Stop on our own once someone has spoken and then gone quiet this long:
 * shorter once they've been talking a while (a whole request), longer just
 * after they start ("Set a timer for… ten minutes").
 */
const SILENCE_STOP_MS = 800;
const EARLY_SILENCE_STOP_MS = 1_200;
/** Talking for less than this counts as "just started". */
const EARLY_SPEECH_MS = 1_200;
/** Give up if nobody says anything for this long. */
const NO_SPEECH_MS = 6_000;
const SPEECH_LEVEL = 0.035;
const RESULT_CLOSE_MS = 10_000;
const ERROR_CLOSE_MS = 45_000;

type VoiceAction = { type: string; [key: string]: unknown };
interface CommandResponse {
  heard: string;
  action: VoiceAction;
  /** From the AI step: everything it did, in order. Timers among them are for this screen to run. */
  actions?: VoiceAction[];
  reply: string;
}

type Phase =
  | { kind: "idle" }
  | { kind: "starting" }
  | { kind: "listening"; startedAt: number; heardSound: boolean }
  | { kind: "thinking"; heard: string | null; since: number }
  | { kind: "result"; heard: string; reply: string; ok: boolean }
  | { kind: "error"; title: string; message: string; micProblem?: boolean };

/** What the server needs to know about this screen's timers. */
function describeTimers(running: KioskTimer[]) {
  const now = Date.now();
  return running.map(timer => ({ id: timer.id, label: timer.label, secondsLeft: Math.max(0, Math.round((timer.endsAt - now) / 1000)) }));
}

export interface VoiceTimerControls {
  timers: KioskTimer[];
  start: (minutes: number, label: string) => void;
  remove: (id: string) => void;
  max: number;
}

function pickMimeType(): string | undefined {
  if (typeof MediaRecorder === "undefined") return undefined;
  return ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"].find(type => MediaRecorder.isTypeSupported(type));
}

function micErrorPhase(error: unknown): Phase {
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return {
      kind: "error",
      micProblem: true,
      title: "The microphone is turned off",
      message: "This screen isn't allowed to use the microphone. A parent can turn it on in the tablet's settings (in Fully Kiosk Browser: Web Content Settings → Enable Microphone Access).",
    };
  }
  if (name === "NotFoundError" || name === "OverconstrainedError") {
    return { kind: "error", micProblem: true, title: "No microphone found", message: "This screen doesn't have a microphone I can use." };
  }
  if (name === "NotReadableError" || name === "AbortError") {
    return { kind: "error", micProblem: true, title: "The microphone is busy", message: "Another app is using the microphone. Try again in a moment." };
  }
  return { kind: "error", micProblem: true, title: "Couldn't start listening", message: "Something went wrong with the microphone. Try again." };
}

function spokenDuration(ms: number): string {
  const total = Math.max(1, Math.round(ms / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  const parts: string[] = [];
  if (hours) parts.push(`${hours} ${hours === 1 ? "hour" : "hours"}`);
  if (minutes) parts.push(`${minutes} ${minutes === 1 ? "minute" : "minutes"}`);
  if (seconds && !hours && minutes < 5) parts.push(`${seconds} ${seconds === 1 ? "second" : "seconds"}`);
  return parts.join(" and ");
}

function timerName(timer: KioskTimer): string {
  return timer.label === "Timer" ? "Your timer" : `The ${timer.label.toLowerCase()} timer`;
}

function findTimers(timers: KioskTimer[], label: string | null): KioskTimer[] {
  if (!label) return timers;
  const wanted = label.toLowerCase();
  return timers.filter(timer => timer.label.toLowerCase().includes(wanted) || wanted.includes(timer.label.toLowerCase()));
}

async function postMusic(action: "pause" | "play"): Promise<boolean> {
  try {
    const response = await fetch(`/api/kiosk/music/${action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    const body = await response.json().catch(() => null) as { ok?: boolean } | null;
    return response.ok && body?.ok === true;
  } catch {
    return false;
  }
}

/** Pauses Spotify while the mic is open, so the speakers don't drown out the person talking. */
async function pauseMusicIfPlaying(): Promise<boolean> {
  try {
    const response = await fetch("/api/kiosk/music", { cache: "no-store" });
    if (!response.ok) return false;
    const state = await response.json() as { nowPlaying?: { isPlaying?: boolean } | null };
    if (!state.nowPlaying?.isPlaying) return false;
    return await postMusic("pause");
  } catch {
    return false;
  }
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function useKioskVoice({ timeZone, timerControls, onChanged }: {
  timeZone: string;
  timerControls: VoiceTimerControls;
  /** Something changed on the server (a reminder or chore); refresh the screen. */
  onChanged: () => void;
}) {
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  const recorder = useRef<MediaRecorder | null>(null);
  const stream = useRef<MediaStream | null>(null);
  const meter = useRef<{ context: AudioContext; frame: number } | null>(null);
  const stopTimer = useRef<number | null>(null);
  const cancelled = useRef(false);
  /** Each listen gets a number; anything finishing for an older one is dropped. */
  const run = useRef(0);
  const inFlight = useRef<AbortController | null>(null);
  /** Set when the screen gave up because nobody spoke, so the clip isn't sent. */
  const gaveUp = useRef(false);
  const musicPaused = useRef<Promise<boolean> | null>(null);
  const timers = useRef(timerControls);
  timers.current = timerControls;

  const releaseMic = useCallback(() => {
    if (stopTimer.current !== null) window.clearTimeout(stopTimer.current);
    stopTimer.current = null;
    if (meter.current) {
      cancelAnimationFrame(meter.current.frame);
      void meter.current.context.close().catch(() => undefined);
      meter.current = null;
    }
    stream.current?.getTracks().forEach(track => track.stop());
    stream.current = null;
  }, []);

  useEffect(() => () => {
    cancelled.current = true;
    if (recorder.current?.state === "recording") recorder.current.stop();
    releaseMic();
  }, [releaseMic]);

  /** Puts paused music back on, unless what was said already took care of the music. */
  const resumeMusic = useCallback(async (actions: VoiceAction[]) => {
    const paused = musicPaused.current;
    musicPaused.current = null;
    if (!paused || !(await paused)) return;
    const handledMusic = actions.some(action => action.done !== false && (
      action.type === "music.playlist"
      || (action.type === "music.control" && (action.command === "pause" || action.command === "play"))
      || (action.type === "timer.cancel" && action.pausedMusic === true)));
    if (!handledMusic) await postMusic("play");
  }, []);

  const finish = useCallback((next: Phase, actions: VoiceAction[]) => {
    setPhase(next);
    // Queued after anything already being said (a reminder, say), not over it.
    if (next.kind === "result" && next.reply) void speak(next.reply, "voice");
    void resumeMusic(actions);
  }, [resumeMusic]);

  /** Timers live on this screen, so the screen carries them out and words the reply. */
  const runTimerAction = useCallback(async (response: CommandResponse): Promise<{ reply: string; action: VoiceAction }> => {
    const { action } = response;
    const { timers: running, start, remove, max } = timers.current;
    const label = typeof action.label === "string" ? action.label : null;
    if (action.type === "timer.start") {
      if (running.length >= max) return { reply: "That's the most timers this screen can run at once. Cancel one first.", action: { ...action, done: false } };
      start(Number(action.seconds) / 60, label ? capitalize(label) : "Timer");
      return { reply: response.reply, action };
    }
    if (action.type === "timer.check") {
      const now = Date.now();
      const matches = findTimers(running, label).filter(timer => timer.endsAt > now);
      if (matches.length === 0) return { reply: label ? `There's no ${label} timer running.` : "There's no timer running.", action };
      return {
        reply: matches.sort((a, b) => a.endsAt - b.endsAt)
          .map(timer => `${timerName(timer)} has ${spokenDuration(timer.endsAt - now)} left.`).join(" "),
        action,
      };
    }
    // timer.cancel
    if (typeof action.timerId === "string") {
      // The AI picked one exact timer from the list this screen sent.
      const timer = running.find(item => item.id === action.timerId);
      if (!timer) return { reply: "That timer had already finished.", action: { ...action, done: false } };
      remove(timer.id);
      return { reply: `${timerName(timer)} is cancelled.`, action };
    }
    if (action.all === true) {
      running.forEach(timer => remove(timer.id));
      return { reply: running.length ? "All timers cancelled." : "There's no timer running.", action };
    }
    if (running.length === 0 && !label) {
      // A bare "stop" with no timer: stop the music instead.
      if (await postMusic("pause")) return { reply: "Paused.", action: { ...action, pausedMusic: true } };
      return { reply: "There's no timer running.", action };
    }
    const ringing = running.filter(timer => timer.endsAt <= Date.now());
    const matches = label ? findTimers(running, label) : ringing.length ? ringing : running;
    if (matches.length === 0) return { reply: `There's no ${label} timer.`, action };
    if (matches.length > 1 && !label && ringing.length === 0) {
      const named = matches.find(timer => timer.label !== "Timer");
      const example = named ? `"cancel the ${named.label.toLowerCase()} timer", ` : "";
      return { reply: `There are ${matches.length} timers running. Say ${example}"cancel all timers", or tap the X on the one you want to stop.`, action };
    }
    matches.forEach(timer => remove(timer.id));
    return { reply: matches.length === 1 ? `${timerName(matches[0])} is cancelled.` : "Timers cancelled.", action };
  }, []);

  const handleClip = useCallback(async (blob: Blob) => {
    if (cancelled.current) return;
    const myRun = run.current;
    const controller = new AbortController();
    inFlight.current = controller;
    // Closed (or started over) while waiting: do nothing more for this clip.
    const stale = () => cancelled.current || run.current !== myRun;
    setPhase({ kind: "thinking", heard: null, since: Date.now() });
    let actions: VoiceAction[] = [];
    try {
      const transcribed = await fetch("/api/kiosk/voice/transcribe", {
        method: "POST",
        headers: { "Content-Type": blob.type || "application/octet-stream" },
        body: blob,
        signal: controller.signal,
      });
      const transcript = await transcribed.json().catch(() => null) as { text?: string; error?: string } | null;
      if (stale()) return;
      if (!transcribed.ok) {
        finish({ kind: "error", title: "Sorry", message: transcript?.error ?? "I couldn't understand that. Try again." }, []);
        return;
      }
      const text = (transcript?.text ?? "").trim();
      if (!text) {
        finish({ kind: "error", title: "I didn't catch that", message: "Tap the microphone and try again, a little closer to the screen." }, []);
        return;
      }
      if (stale()) return;
      // Show what was heard before anything happens.
      setPhase({ kind: "thinking", heard: text, since: Date.now() });
      const commanded = await fetch("/api/kiosk/voice/command", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // The running timers, so "how long is left" or "make it 15" can be answered.
        // speakAhead: the screen can play the server's voice (sound isn't locked), so making it now isn't wasted.
        body: JSON.stringify({ text, timezone: timeZone, timers: describeTimers(timers.current.timers), speakAhead: !kioskAudioLocked() }),
        signal: controller.signal,
      });
      const result = await commanded.json().catch(() => null) as (CommandResponse & { error?: string }) | null;
      if (stale()) {
        // It may already have happened on the server; show the change, but say nothing.
        if (result?.action?.done === true || result?.actions?.some(item => item.done === true)) onChanged();
        return;
      }
      if (!commanded.ok || !result) {
        finish({ kind: "error", title: "Sorry", message: result?.error ?? "Something went wrong. Try again." }, []);
        return;
      }
      const action = result.action;
      let reply = result.reply;
      let ok = !["refused", "not_understood"].includes(action.type) && action.done !== false;
      if (result.actions) {
        // The AI step already worded the reply; the screen only runs its
        // timers, and adds a word if one of them couldn't be done after all.
        actions = [];
        for (const item of result.actions) {
          if (!item.type.startsWith("timer.")) { actions.push(item); continue; }
          const ran = await runTimerAction({ ...result, action: item });
          actions.push(ran.action);
          if (ran.action.done === false) {
            reply = `${reply} ${ran.reply}`;
            ok = false;
          }
        }
        if (actions.some(item => item.done === true)) onChanged();
      } else {
        let single = action;
        if (single.type.startsWith("timer.")) ({ reply, action: single } = await runTimerAction(result));
        if (single.done === true) onChanged();
        actions = [single];
      }
      finish({ kind: "result", heard: result.heard || text, reply, ok }, actions);
    } catch {
      if (stale()) return;
      finish({ kind: "error", title: "No connection", message: "I couldn't reach HomeHub. Check the internet and try again." }, actions);
    } finally {
      if (inFlight.current === controller) inFlight.current = null;
    }
  }, [finish, onChanged, runTimerAction, timeZone]);

  const stopRef = useRef<() => void>(() => undefined);
  const stop = useCallback(() => stopRef.current(), []);

  const listen = useCallback(async () => {
    if (phase.kind === "starting" || phase.kind === "listening" || phase.kind === "thinking") return;
    cancelled.current = false;
    gaveUp.current = false;
    run.current += 1;
    stopSpeaking();
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setPhase({ kind: "error", micProblem: true, title: "Voice isn't available here", message: "This browser can't record from the microphone. Voice needs a secure (https) page in a current browser." });
      return;
    }
    setPhase({ kind: "starting" });
    // Have the server fetch what an answer might need while they're still talking (reads only, nothing paid).
    void fetch("/api/kiosk/voice/warm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ timezone: timeZone }),
    }).catch(() => undefined);
    musicPaused.current = pauseMusicIfPlaying();
    let media: MediaStream;
    try {
      media = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
    } catch (error) {
      finish(micErrorPhase(error), []);
      return;
    }
    if (cancelled.current) { media.getTracks().forEach(track => track.stop()); return; }
    stream.current = media;

    const mimeType = pickMimeType();
    let rec: MediaRecorder;
    try {
      // 32 kbps keeps 10 seconds near 40 KB, well under the server's limit.
      rec = new MediaRecorder(media, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: 32_000 });
    } catch (error) {
      releaseMic();
      finish(micErrorPhase(error), []);
      return;
    }
    recorder.current = rec;
    const chunks: Blob[] = [];
    rec.ondataavailable = event => { if (event.data.size > 0) chunks.push(event.data); };
    rec.onstop = () => {
      releaseMic();
      recorder.current = null;
      if (cancelled.current) return;
      if (gaveUp.current) {
        finish({ kind: "error", title: "I didn't hear anything", message: "Tap Talk and start speaking right away, close to the screen." }, []);
        return;
      }
      void handleClip(new Blob(chunks, { type: rec.mimeType || mimeType || "audio/webm" }));
    };

    // Watch the sound level so the clip ends when the person stops talking.
    let speechSeen = false;
    const startedAt = Date.now();
    try {
      const context = new AudioContext();
      const analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      context.createMediaStreamSource(media).connect(analyser);
      const samples = new Float32Array(analyser.fftSize);
      let lastLoud = startedAt;
      let firstLoud = 0;
      const check = () => {
        analyser.getFloatTimeDomainData(samples);
        let sum = 0;
        for (const sample of samples) sum += sample * sample;
        const level = Math.sqrt(sum / samples.length);
        const now = Date.now();
        if (level > SPEECH_LEVEL) {
          lastLoud = now;
          if (!firstLoud) firstLoud = now;
          if (!speechSeen) { speechSeen = true; setPhase({ kind: "listening", startedAt, heardSound: true }); }
        }
        const quietFor = lastLoud - firstLoud < EARLY_SPEECH_MS ? EARLY_SILENCE_STOP_MS : SILENCE_STOP_MS;
        if ((speechSeen && now - lastLoud > quietFor) || (!speechSeen && now - startedAt > NO_SPEECH_MS)) {
          gaveUp.current = !speechSeen;
          if (recorder.current?.state === "recording") recorder.current.stop();
          return;
        }
        if (meter.current) meter.current.frame = requestAnimationFrame(check);
      };
      meter.current = { context, frame: requestAnimationFrame(check) };
    } catch {
      meter.current = null; // No level meter: the 10-second limit or a tap ends it.
    }

    rec.start();
    stopTimer.current = window.setTimeout(() => { if (rec.state === "recording") rec.stop(); }, MAX_RECORD_MS);
    setPhase({ kind: "listening", startedAt, heardSound: false });
  }, [finish, handleClip, phase.kind, releaseMic, timeZone]);

  const close = useCallback(() => {
    const wasBusy = phase.kind === "starting" || phase.kind === "listening";
    cancelled.current = true;
    run.current += 1;
    inFlight.current?.abort();
    inFlight.current = null;
    if (recorder.current?.state === "recording") recorder.current.stop();
    releaseMic();
    // Closed by hand: don't say the reply after all (a reminder still gets said).
    stopSpeaking("voice");
    setPhase({ kind: "idle" });
    if (wasBusy) void resumeMusic([]);
  }, [phase.kind, releaseMic, resumeMusic]);

  // Done talking: send the clip. Still getting the mic ready: there's nothing to send, so cancel.
  stopRef.current = () => {
    if (recorder.current?.state === "recording") recorder.current.stop();
    else if (phase.kind === "starting") close();
  };

  // Results close themselves after a while so the screen goes back to normal.
  // Problems stay up longer, so there's time to read them.
  useEffect(() => {
    if (phase.kind !== "result" && phase.kind !== "error") return;
    // Long answers stay up while they're read out (about 15 characters a second), plus a moment.
    const closeAfter = phase.kind === "error" ? ERROR_CLOSE_MS : Math.max(RESULT_CLOSE_MS, 4_000 + phase.reply.length * 70);
    const timer = window.setTimeout(() => setPhase({ kind: "idle" }), closeAfter);
    return () => window.clearTimeout(timer);
  }, [phase]);

  return { phase, listen, stop, close };
}

/** The big Talk button in the bottom bar. */
export function VoiceButton({ phase, onListen, onStop, compact = false, wake, wakeLabel }: { phase: Phase; onListen: () => void; onStop: () => void; compact?: boolean; wake?: ReactNode; wakeLabel?: string | null }) {
  const listening = phase.kind === "listening" || phase.kind === "starting";
  return (
    <button
      type="button"
      onClick={listening ? onStop : onListen}
      aria-label={listening ? "Stop listening" : wakeLabel ? `Talk to the screen. ${wakeLabel}` : "Talk to the screen"}
      aria-pressed={listening}
      className={`relative flex items-center justify-center rounded-[1.5rem] font-bold text-white ${compact
        ? "min-h-14 flex-col gap-0.5 text-sm min-[900px]:flex-row min-[900px]:gap-2 min-[900px]:text-base"
        : "min-h-20 flex-col gap-1 text-base sm:text-lg"} shadow-md transition-transform active:scale-95 ${listening
        ? "bg-rose-600 shadow-rose-600/40"
        : "bg-gradient-to-br from-violet-600 to-primary shadow-primary/30"}`}
    >
      {listening && <span className="absolute inset-0 rounded-[1.5rem] ring-4 ring-rose-400/70 motion-safe:animate-pulse" />}
      {listening
        ? <Square className={compact ? "h-5 w-5 fill-current min-[900px]:h-6 min-[900px]:w-6" : "h-7 w-7 fill-current"} />
        : <Mic className={compact ? "h-5 w-5 min-[900px]:h-6 min-[900px]:w-6" : "h-8 w-8"} />}
      {listening ? "Stop" : "Talk"}
      {wake}
    </button>
  );
}

function Countdown({ startedAt }: { startedAt: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 100);
    return () => window.clearInterval(timer);
  }, []);
  const left = Math.max(0, MAX_RECORD_MS - (now - startedAt));
  return (
    <div className="mx-auto h-3 w-full max-w-md overflow-hidden rounded-full bg-white/25" aria-hidden>
      <div className="h-full rounded-full bg-white transition-[width] duration-100" style={{ width: `${(left / MAX_RECORD_MS) * 100}%` }} />
    </div>
  );
}

/** After a moment, says it's still working, so a slow answer doesn't look stuck from across the kitchen. */
function ThinkingNote({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, []);
  const waited = now - since;
  if (waited < 1_200) return <p className="h-9" aria-hidden />;
  return <p className="h-9 text-2xl font-semibold text-muted-foreground">{waited < 4_000 ? "Thinking…" : "Still thinking, one moment…"}</p>;
}

const EXAMPLES = ["“Set a timer for 10 minutes”", "“Pause the music”", "“What's on today?”", "“Do I need a jacket?”"];

/**
 * The sheet that says, unmistakably, when the screen is listening, what it
 * heard, and what it did.
 */
export function VoiceSheet({ phase, onStop, onClose, onRetry, compact = false }: {
  phase: Phase; onStop: () => void; onClose: () => void; onRetry: () => void;
  /** A short window: smaller type and buttons so the sheet fits under the top of the screen. */
  compact?: boolean;
}) {
  if (phase.kind === "idle") return null;
  const listening = phase.kind === "listening" || phase.kind === "starting";
  const action = compact ? "min-h-14 px-8 text-xl" : "min-h-20 px-10 text-2xl";
  const gap = compact ? "gap-3" : "gap-5";
  return (
    <div className="fixed inset-0 z-40 flex items-end bg-black/50 backdrop-blur-sm" onClick={onClose}>
      <div
        role="dialog"
        aria-label="Voice"
        aria-live="polite"
        onClick={event => event.stopPropagation()}
        className={`relative w-full rounded-t-[2.25rem] text-center ${compact ? "px-8 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-6" : "px-10 pb-[max(2.5rem,env(safe-area-inset-bottom))] pt-10"} shadow-2xl ${listening
          ? "bg-gradient-to-b from-rose-600 to-rose-700 text-white"
          : "bg-card text-foreground"}`}
      >
        <button type="button" onClick={onClose} aria-label="Close" className={`absolute flex items-center ${compact ? "right-4 top-4 h-12 w-12" : "right-6 top-6 h-16 w-16"} justify-center rounded-full ${listening ? "active:bg-white/15" : "active:bg-muted"}`}>
          <X className="h-8 w-8" />
        </button>

        {listening && (
          <div className={`flex flex-col items-center ${compact ? "gap-3" : "gap-6"}`}>
            <button type="button" onClick={onStop} aria-label="Done talking" className={`relative flex items-center justify-center ${compact ? "h-28 w-28" : "h-44 w-44"}`}>
              <span className="absolute inset-0 rounded-full bg-white/20 motion-safe:animate-ping" />
              <span className="absolute inset-3 rounded-full bg-white/25" />
              <span className={`relative flex items-center justify-center rounded-full bg-white text-rose-600 shadow-2xl ${compact ? "h-20 w-20" : "h-32 w-32"}`}>
                <Mic className={compact ? "h-10 w-10" : "h-16 w-16"} />
              </span>
            </button>
            <p className={`font-serif font-bold ${compact ? "text-4xl" : "text-6xl"}`}>{phase.kind === "starting" ? "Getting ready…" : "Listening…"}</p>
            <p className={`font-semibold text-white/85 ${compact ? "text-xl" : "text-2xl"}`}>
              {phase.kind === "listening" && phase.heardSound ? "Tap when you're done, or just stop talking." : "Say what you'd like."}
            </p>
            {phase.kind === "listening" && <Countdown startedAt={phase.startedAt} />}
            {!(phase.kind === "listening" && phase.heardSound) && (
              <ul className={`flex flex-wrap justify-center gap-2 font-semibold text-white/80 ${compact ? "text-base" : "text-lg"}`}>
                {EXAMPLES.map(example => <li key={example} className={`rounded-full bg-white/15 px-4 ${compact ? "py-1" : "py-2"}`}>{example}</li>)}
              </ul>
            )}
          </div>
        )}

        {phase.kind === "thinking" && (
          <div className={`flex flex-col items-center ${compact ? "gap-3 py-2" : "gap-6 py-4"}`}>
            <Loader2 className={`animate-spin text-primary ${compact ? "h-12 w-12" : "h-20 w-20"}`} />
            {phase.heard ? (
              <>
                <p className="text-xl font-bold uppercase tracking-[0.14em] text-muted-foreground">I heard</p>
                <p className={`font-serif font-semibold leading-tight ${compact ? "text-4xl" : "text-5xl"}`}>“{phase.heard}”</p>
                <ThinkingNote since={phase.since} />
              </>
            ) : (
              <p className={`font-serif font-semibold ${compact ? "text-4xl" : "text-5xl"}`}>One moment…</p>
            )}
          </div>
        )}

        {phase.kind === "result" && (
          <div className={`flex flex-col items-center py-2 ${gap}`}>
            <p className="text-xl font-bold uppercase tracking-[0.14em] text-muted-foreground">I heard</p>
            <p className={`font-serif font-semibold leading-tight text-muted-foreground ${compact ? "text-3xl" : "text-4xl"}`}>“{phase.heard}”</p>
            <p className={`max-w-3xl font-serif font-bold leading-tight ${phase.reply.length > 140 ? (compact ? "text-2xl" : "text-3xl") : (compact ? "text-4xl" : "text-5xl")} ${phase.ok ? "" : "text-amber-700 dark:text-amber-400"}`}>{phase.reply}</p>
            <div className={`flex gap-4 ${compact ? "mt-1" : "mt-4"}`}>
              <button type="button" onClick={onRetry} className={`flex items-center gap-3 rounded-full bg-primary ${action} font-bold text-primary-foreground shadow-lg shadow-primary/30`}>
                <Mic className="h-8 w-8" /> Ask again
              </button>
              <button type="button" onClick={onClose} className={`rounded-full border-2 border-border ${action} font-bold active:bg-muted`}>Done</button>
            </div>
          </div>
        )}

        {phase.kind === "error" && (
          <div className={`flex flex-col items-center py-2 ${gap}`}>
            {phase.micProblem
              ? <MicOff className={`text-destructive ${compact ? "h-12 w-12" : "h-20 w-20"}`} />
              : <AlertCircle className={`text-amber-600 ${compact ? "h-12 w-12" : "h-20 w-20"}`} />}
            <p className={`font-serif font-bold ${compact ? "text-4xl" : "text-5xl"}`}>{phase.title}</p>
            <p className={`max-w-2xl text-muted-foreground ${compact ? "text-xl" : "text-2xl"}`}>{phase.message}</p>
            <div className={`flex gap-4 ${compact ? "mt-1" : "mt-4"}`}>
              <button type="button" onClick={onRetry} className={`flex items-center gap-3 rounded-full bg-primary ${action} font-bold text-primary-foreground shadow-lg shadow-primary/30`}>
                <RotateCcw className="h-8 w-8" /> Try again
              </button>
              <button type="button" onClick={onClose} className={`rounded-full border-2 border-border ${action} font-bold active:bg-muted`}>Close</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
