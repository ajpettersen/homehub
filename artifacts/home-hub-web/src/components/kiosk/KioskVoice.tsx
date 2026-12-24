import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { AlertCircle, Loader2, Mic, MicOff, RotateCcw, Square, X } from "lucide-react";
import { kioskAudioLocked, kioskKeptSpeechPlays, kioskMakingSound, kioskSpeakAhead, playChime, playHeardCue, speak, stopSpeaking } from "@/lib/kioskAudio";
import { isQuietHour } from "@/lib/kioskPopups";
import { refreshSpeechChoice } from "@/lib/deviceSpeech";
import type { KioskTimer } from "@/components/kiosk/KioskTimers";
import { findTimers, spokenTimerName } from "@/lib/kioskTimerMath";
import { pausedHereSince } from "@/components/kiosk/musicHold";
import { earlyTryDue, turnEnd } from "@/lib/kioskTurn";
import { LIVE_HEDGE_MS, LiveTurn } from "@/lib/kioskLiveTurn";
import { TURN_END, TurnListener, UNFINISHED_SILENCE_MS, type TurnEndWhy } from "@/lib/kioskTurnListener";
import { LIVE_FALLBACK, liveStreamsOpened, liveTranscribeWanted, openLiveStream, type LiveStream } from "@/lib/kioskLiveTranscribe";
import { musicAfter, voiceTab, type VoiceTab } from "@/lib/kioskVoiceTab";
import { noteMusicPlaying } from "@/lib/kioskMusicState";
import { closesConversation, notForScreen, replyExpectsAnswer, restAfterSaid } from "@/lib/kioskConversation";
import { wakeTurnWas } from "@/lib/kioskWakeBurst";
import { noteTurnStart, noteWakeTiming, openMicrophone, recentWake, recordSharedMic, sharedMicLive, wakeStats } from "@/lib/kioskMic";
import { speakerForWake, voiceFitForWake } from "@/lib/kioskWakeSpeaker";
import { KioskCameraHost, kioskCameraOpen, showCameraFromVoice } from "./KioskCameraView";
import { coloringFromVoice } from "./KioskColoring";

// Tap-to-talk for the wall screen. The microphone is opened only after a tap
// and closed as soon as the clip is done (at most 10 seconds), so audio never
// leaves the tablet otherwise. The clip goes to /api/kiosk/voice/transcribe,
// what was heard is shown, and only then is it sent to /api/kiosk/voice/command,
// which can do just the few things the wall screen allows.

const MAX_RECORD_MS = 10_000;
// When the turn is over (stop on our own once they've gone quiet, sooner
// once their words look finished, and in a busy room once their request is
// in and they've stopped while others talk on) is lib/kioskTurnListener.ts,
// which dev/voice-turn-sim.mjs runs too.
/** Give up if nobody says anything for this long. */
const NO_SPEECH_MS = 6_000;
/**
 * Woken by the name and nobody talks: probably a false wake (the TV, a
 * word that sounded like it). Give up sooner, and quietly: no error card,
 * nothing said. Someone who meant it is already talking by then.
 */
const WAKE_NO_SPEECH_MS = 4_000;
/** A result whose speech never finishes (the audio stuck) still goes away after this. */
const RESULT_CLOSE_MS = 8_000;
/** After an action's confirmation (music, a timer…) with sound off: long enough to glance at. */
const ACTION_CLOSE_MS = 1_500;
/** After an answer is spoken: a moment to read it. */
const ANSWER_LINGER_MS = 2_000;
// A conversation, like a voice assistant in a car: after every reply it
// listens a few seconds more, no wake name needed, counted from when it
// finished speaking. Silence closes it quietly, so one question with no quick
// follow-up ends right after the answer; talking keeps it going (the server
// keeps the last exchanges). Goodbyes ("thanks", "bye", "good night") close
// it with a soft chime, and talk in the window that isn't for the screen
// (people talking to each other, the TV) closes it quietly instead of being
// answered (lib/kioskConversation.ts; the server's lib/voiceConversation.ts
// says whether a reply asked something, which gets a longer window).
/** After a reply: how long to wait for someone to speak. */
const FOLLOW_UP_MS = 4_500;
/** After a reply that asks or offers something ("Which room?", "Want me to…?"): a little longer to answer. */
const FOLLOW_UP_ASKS_MS = 7_000;
/** Follow-ups in a row before it goes quiet and waits for the name again: enough for a real back-and-forth. */
const MAX_FOLLOW_UPS = 20;
/**
 * Past this many, it listens again only after a reply that asked something:
 * a long chain of plain answers is more likely a TV being answered than a
 * person, and each turn is a paid transcription and AI request.
 */
const MAX_PLAIN_FOLLOW_UPS = 8;
/** Starting or moving music: don't hold it down waiting for more, just let it play (unless the reply asks). */
const STARTS_MUSIC = /^(music\.(playlist|more)|rooms\.)/;
/** Live transcription of a follow-up starts this far before its talking began (the first sound of a word is quiet). */
const LIVE_LEAD_MS = 500;
/** "Turn it off in 20 minutes": when the screen pauses the music (ms since the epoch). */
const MUSIC_OFF_KEY = "homehub.kiosk.voice.musicOffAt";
/** The Music tab's last place, so "play X" goes where music last played from this screen. */
const LAST_PLACE_KEY = "homehub.kiosk.music.lastPlace";
const ERROR_CLOSE_MS = 7_000;
/** A microphone problem says what to change, so it stays up long enough to do it. */
const FIX_CLOSE_MS = 30_000;
/** Action types that do something (as opposed to answering), so the sheet just goes away after them. */
const DOING = /^(timer\.(start|cancel|add)|reminder\.add|chore\.complete|music\.(control|volume|playlist|shuffle|more|sleep)|rooms\.|done$)/;
// End of turn. After a short pause the clip so far goes to transcription
// early (lib/kioskTurn.ts reads it): finished words end the turn as soon as
// they're back, and that transcription is used, so the answer starts about
// half a second sooner; words that trail off ("…and", "remind me to") wait
// longer. Talking again throws the early copy away; then one more try is
// allowed at the next pause. Without it, a pause mid-sentence (common after
// the wake name: say it, wait for the chime, start, pause) left nothing but a
// whole new transcription after the person stopped, which took 5–9 s on the
// tablet against 1.4–2.2 s. Each try is one more short transcription
// (counted in the household's daily transcription limit), never two at once.
type Transcribed = { ok: boolean; body: { text?: string; error?: string } | null; ms: number };
function startTranscribe(blob: Blob, signal: AbortSignal): Promise<Transcribed> {
  const sentAt = performance.now();
  return fetch("/api/kiosk/voice/transcribe", {
    method: "POST",
    headers: { "Content-Type": blob.type || "application/octet-stream" },
    body: blob,
    signal,
  }).then(
    async response => ({ ok: response.ok, body: await response.json().catch(() => null) as Transcribed["body"], ms: performance.now() - sentAt }),
    error => { throw error; },
  );
}

type VoiceAction = { type: string; [key: string]: unknown };
interface CommandResponse {
  heard: string;
  action: VoiceAction;
  /** From the AI step: everything it did, in order. Timers among them are for this screen to run. */
  actions?: VoiceAction[];
  reply: string;
  /** The reply asks or offers something, or they trailed off: listen for the answer (absent from older servers). */
  expectsReply?: boolean;
  /** The reply's first part, already said from /command's early answer: only the rest is still to say. */
  said?: string;
}

type Phase =
  | { kind: "idle" }
  // followUp: the reply it's listening for an answer to ("Which room?"), no wake name needed.
  | { kind: "starting"; followUp?: string; windowMs?: number }
  | { kind: "listening"; startedAt: number; heardSound: boolean; followUp?: string }
  | { kind: "thinking"; heard: string | null; since: number }
  // doing: it did something (music, a timer…) rather than answering a question.
  // expects: the reply asks or offers something, so it listens for the answer.
  | { kind: "result"; heard: string; reply: string; ok: boolean; doing?: boolean; expects?: boolean }
  | { kind: "error"; title: string; message: string; micProblem?: boolean };

/** What the server needs to know about this screen's timers. */
function describeTimers(running: KioskTimer[]) {
  const now = Date.now();
  return running.map(timer => ({ id: timer.id, label: timer.label, ...(timer.number ? { number: timer.number } : {}), secondsLeft: Math.max(0, Math.round((timer.endsAt - now) / 1000)) }));
}

export interface VoiceTimerControls {
  timers: KioskTimer[];
  start: (minutes: number, label: string) => void;
  remove: (id: string) => void;
  /** Adds time (adjustTimer: a ringing timer starts again for that long). */
  adjust: (id: string, deltaMs: number) => void;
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

/**
 * Lowers the music while the mic is open (like a smart speaker), so the
 * speakers don't drown out the person talking. A speaker whose volume can't
 * be set is paused instead.
 */
async function lowerMusic(): Promise<"ducked" | "paused" | null> {
  try {
    const response = await fetch("/api/kiosk/voice/duck", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ on: true }),
    });
    const body = await response.json().catch(() => null) as { ducked?: boolean; needsPause?: boolean } | null;
    if (body?.ducked) return "ducked";
    if (body?.needsPause) return (await postMusic("pause")) ? "paused" : null;
  } catch {
    // Offline: leave the music alone.
  }
  return null;
}

function readLastPlace(): string | null {
  try { return window.localStorage.getItem(LAST_PLACE_KEY); } catch { return null; }
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function useKioskVoice({ timeZone, timerControls, onChanged, onShowTab }: {
  timeZone: string;
  timerControls: VoiceTimerControls;
  /** Something changed on the server (a reminder or chore); refresh the screen. */
  onChanged: () => void;
  /**
   * The conversation is over and the sheet has closed: the tab that shows
   * what was last done (music, chores…). Never during a follow-up, and only
   * for something that worked.
   */
  onShowTab?: (tab: VoiceTab) => void;
}) {
  const [phase, setPhase] = useState<Phase>({ kind: "idle" });
  /** The recording in progress (its own microphone, or the wake listener's shared one). */
  const recorder = useRef<{ stop(): void } | null>(null);
  /** Numbers only, for tuning on the tablet; sent with /command. */
  const timing = useRef<Record<string, number>>({});
  // When the person stopped talking, and how long until the reply's first sound (sent with the next turn).
  const turnEndedAt = useRef<number | null>(null);
  const lastFirstAudio = useRef<number | null>(null);
  /**
   * How loud the person talking to the screen was (lib/kioskTurn.ts askerGate),
   * kept for this conversation's follow-ups: talking well under it is someone
   * else in the room, so it neither opens a follow-up nor keeps one going.
   */
  const conversationAsker = useRef(0);
  const stream = useRef<MediaStream | null>(null);
  const meter = useRef<{ context: AudioContext; frame: number } | null>(null);
  const stopTimer = useRef<number | null>(null);
  const cancelled = useRef(false);
  /** Each listen gets a number; anything finishing for an older one is dropped. */
  const run = useRef(0);
  const inFlight = useRef<AbortController | null>(null);
  /** Set when the screen gave up because nobody spoke, so the clip isn't sent. */
  const gaveUp = useRef(false);
  /** This conversation was started by the wake name (not a tap): misfires end quietly. */
  const fromWake = useRef(false);
  /** When the wake that started this conversation was heard, to send its speaker guess with the first turn only. */
  const wakeAt = useRef<number | null>(null);
  /** How the music was quieted for this conversation (it spans follow-ups). */
  const musicLowered = useRef<Promise<"ducked" | "paused" | null> | null>(null);
  /** When the music was lowered or paused for this conversation (Date.now()). */
  const musicLoweredAt = useRef(0);
  /** Everything done in this conversation, so a paused song isn't restarted over a new one. */
  const conversationActions = useRef<VoiceAction[]>([]);
  const followUps = useRef(0);
  /** The last reply asked or offered something, so a bare "okay" now is an answer. */
  const lastAsked = useRef(false);
  const listenRef = useRef<(options?: { followUp?: string; windowMs?: number }) => Promise<void>>(async () => undefined);
  const closeRef = useRef<() => void>(() => undefined);
  const timers = useRef(timerControls);
  timers.current = timerControls;
  /** Where to go when this conversation's sheet closes. */
  const pendingTab = useRef<VoiceTab | null>(null);
  const showTabRef = useRef(onShowTab);
  showTabRef.current = onShowTab;
  const showPendingTab = useCallback(() => {
    const tab = pendingTab.current;
    pendingTab.current = null;
    if (tab) showTabRef.current?.(tab);
  }, []);

  // Someone taps the screen (another tab, a chore…) while it waits for a
  // follow-up: they've chosen where to be, so don't move them afterwards.
  // Talk itself is left out: tapping it there ends the conversation as usual.
  const waitingForFollowUp = (phase.kind === "starting" || phase.kind === "listening") && phase.followUp !== undefined;
  useEffect(() => {
    if (!waitingForFollowUp) return;
    const touched = (event: MouseEvent) => {
      if (event.target instanceof Element && event.target.closest("[data-kiosk-talk]")) return;
      pendingTab.current = null;
    };
    document.addEventListener("click", touched, true);
    return () => document.removeEventListener("click", touched, true);
  }, [waitingForFollowUp]);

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
    recorder.current?.stop();
    releaseMic();
  }, [releaseMic]);

  /** The conversation is over: bring the music back up (or back on), unless what was said took care of it. */
  const resumeMusic = useCallback(async () => {
    const lowered = musicLowered.current;
    const actions = conversationActions.current;
    musicLowered.current = null;
    conversationActions.current = [];
    followUps.current = 0;
    const how = lowered ? await lowered : null;
    if (how === "ducked") {
      // The server already put it back if a music command ran; this is then a no-op.
      await fetch("/api/kiosk/voice/duck", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ on: false }) }).catch(() => undefined);
      return;
    }
    if (how !== "paused") return;
    const handledMusic = actions.some(action => action.done !== false && (
      action.type === "music.playlist" || action.type === "music.more"
      || (action.type === "music.control" && (action.command === "pause" || action.command === "play"))
      || (action.type === "timer.cancel" && action.pausedMusic === true)));
    // Someone pressed Pause on the screen meanwhile: they want it off, so it isn't put back (./musicHold.ts).
    if (!handledMusic && !pausedHereSince(musicLoweredAt.current)) await postMusic("play");
  }, []);

  const finish = useCallback((next: Phase, actions: VoiceAction[], startedAnswer?: { text: string; said: Promise<void> }) => {
    setPhase(next);
    conversationActions.current.push(...actions);
    if (next.kind === "result" && next.ok) pendingTab.current = voiceTab(actions) ?? pendingTab.current;
    const music = musicAfter(actions);
    if (music !== null) noteMusicPlaying(music);
    const myRun = run.current;
    // Queued after anything already being said (a reminder, say), not over it.
    const endedAt = turnEndedAt.current;
    turnEndedAt.current = null;
    // An answer whose first sentence is already being said: only the rest, fetched now so it follows on.
    const rest = startedAnswer && next.kind === "result" ? restAfterSaid(next.reply, startedAnswer.text) : null;
    const said = startedAnswer && next.kind === "result"
      ? (rest ? speak(rest, "voice", undefined, { prefetch: true }) : startedAnswer.said)
      : next.kind === "result" && next.reply
        ? speak(next.reply, "voice", at => { if (endedAt !== null) lastFirstAudio.current = at - endedAt; })
        : Promise.resolve();
    const shownAt = Date.now();
    void said.then(async () => {
      // Started over (the name again, a tap) or closed meanwhile: that takes over.
      if (cancelled.current || run.current !== myRun) return;
      // A conversation: after every reply, listen a few seconds more (from
      // when it finished speaking), no name needed; silence ends it.
      // Not after music starts (unless it asks something): that's the point, let it play.
      const startedMusic = actions.some(item => STARTS_MUSIC.test(item.type)
        || (item.type === "music.control" && (item.command === "play" || item.command === "resume")));
      lastAsked.current = next.kind === "result" && next.expects === true;
      // Nor while a camera is up: whatever the room says next isn't for the screen, and the view stays.
      if (next.kind === "result" && (!startedMusic || next.expects) && !kioskCameraOpen() && followUps.current < (next.expects ? MAX_FOLLOW_UPS : MAX_PLAIN_FOLLOW_UPS) && !kioskAudioLocked()) {
        // Let the room's echo of the last word die down first.
        while (kioskMakingSound()) await new Promise(resolve => window.setTimeout(resolve, 100));
        if (cancelled.current || run.current !== myRun) return;
        followUps.current += 1;
        await listenRef.current({ followUp: next.reply, windowMs: next.expects ? FOLLOW_UP_ASKS_MS : FOLLOW_UP_MS });
        return;
      }
      if (next.kind === "result") {
        // Get out of the way: an action as soon as its confirmation is said (or
        // after a glance with sound off), an answer a moment after it's said.
        // Something that didn't work stays a little longer: it may say what to do.
        const soundOff = kioskAudioLocked();
        const readFor = Math.max(next.ok ? ANSWER_LINGER_MS : 4_000, 1_500 + next.reply.length * 60);
        const linger = next.ok && next.doing
          ? (soundOff ? Math.max(0, ACTION_CLOSE_MS - (Date.now() - shownAt)) : 0)
          : soundOff ? Math.max(0, readFor - (Date.now() - shownAt)) : next.ok ? ANSWER_LINGER_MS : 4_000;
        window.setTimeout(() => {
          if (cancelled.current || run.current !== myRun) return;
          setPhase(current => current === next ? { kind: "idle" } : current);
          showPendingTab();
        }, linger);
      }
      await resumeMusic();
    });
  }, [resumeMusic, showPendingTab]);

  /** Timers live on this screen, so the screen carries them out and words the reply. */
  const runTimerAction = useCallback(async (response: CommandResponse): Promise<{ reply: string; action: VoiceAction }> => {
    const { action } = response;
    const { timers: running, start, remove, adjust, max } = timers.current;
    const label = typeof action.label === "string" ? action.label : null;
    const number = typeof action.number === "number" ? action.number : undefined;
    const now = Date.now();
    const ringing = running.filter(timer => timer.endsAt <= now);
    const asked = label ? `${label}${number ? ` ${number}` : ""}` : number ? `timer ${number}` : "";
    if (action.type === "timer.which") return { reply: response.reply, action };
    if (action.type === "timer.start") {
      if (running.length >= max) return { reply: "That's the most timers this screen can run at once. Cancel one first.", action: { ...action, done: false } };
      start(Number(action.seconds) / 60, label ? capitalize(label) : "Timer");
      return { reply: response.reply, action };
    }
    if (action.type === "timer.check") {
      const matches = findTimers(running, label, number).filter(timer => timer.endsAt > now);
      if (matches.length === 0) return { reply: asked ? `There's no ${asked} timer running.` : "There's no timer running.", action };
      return {
        reply: matches.sort((a, b) => a.endsAt - b.endsAt)
          .map(timer => `${spokenTimerName(timer)} has ${spokenDuration(timer.endsAt - now)} left.`).join(" "),
        action,
      };
    }
    if (action.type === "timer.add") {
      const seconds = Number(action.seconds);
      // The AI's exact timer, else by name, else the ringing one, else the only one.
      const matches = typeof action.timerId === "string" ? running.filter(timer => timer.id === action.timerId)
        : label || number ? findTimers(running, label, number)
        : ringing.length ? ringing : running;
      if (matches.length === 0) return { reply: asked ? `There's no ${asked} timer.` : "There's no timer running.", action: { ...action, done: false } };
      if (matches.length > 1) return { reply: "Which timer? Say its name, like \"add 2 minutes to the pasta timer\".", action: { ...action, done: false } };
      const [timer] = matches;
      adjust(timer.id, seconds * 1000);
      const left = timer.endsAt <= now ? seconds * 1000 : timer.endsAt - now + seconds * 1000;
      return { reply: `${spokenTimerName(timer)} has ${spokenDuration(left)} left.`, action: { ...action, done: true } };
    }
    // timer.cancel
    if (typeof action.timerId === "string") {
      // The AI picked one exact timer from the list this screen sent.
      const timer = running.find(item => item.id === action.timerId);
      if (!timer) return { reply: "That timer had already finished.", action: { ...action, done: false } };
      remove(timer.id);
      return { reply: `${spokenTimerName(timer)} is cancelled.`, action };
    }
    if (action.all === true) {
      running.forEach(timer => remove(timer.id));
      return { reply: running.length ? "All timers cancelled." : "There's no timer running.", action };
    }
    // "Turn it off" while the alarm rang: only the ringing ones (none left: it was stopped already).
    if (action.ringing === true || (!label && !number && ringing.length > 0)) {
      ringing.forEach(timer => remove(timer.id));
      return { reply: "Stopped.", action };
    }
    if (running.length === 0 && !label && !number) {
      // A bare "stop" with no timer: stop the music instead.
      if (await postMusic("pause")) return { reply: "Paused.", action: { ...action, pausedMusic: true } };
      return { reply: "There's no timer running.", action };
    }
    const matches = label || number ? findTimers(running, label, number) : running;
    if (matches.length === 0) return { reply: `There's no ${asked} timer.`, action };
    if (matches.length > 1 && !label && !number) {
      // The server asks "Which timer?" for this; an older server doesn't.
      return { reply: "Which timer? Say its name, or \"cancel all timers\".", action };
    }
    matches.forEach(timer => remove(timer.id));
    return { reply: matches.length === 1 ? `${spokenTimerName(matches[0])} is cancelled.` : "Timers cancelled.", action };
  }, []);

  const handleClip = useCallback(async (blob: Blob, early?: { result: Promise<Transcribed>; controller: AbortController; live?: boolean }) => {
    if (cancelled.current) { early?.controller.abort(); return; }
    const myRun = run.current;
    const controller = new AbortController();
    inFlight.current = controller;
    // Closing the sheet stops an early transcription too.
    if (early) controller.signal.addEventListener("abort", () => early.controller.abort(), { once: true });
    // Closed (or started over) while waiting: do nothing more for this clip.
    const stale = () => cancelled.current || run.current !== myRun;
    setPhase({ kind: "thinking", heard: null, since: Date.now() });
    // How big the clip was (Opus is about a tenth of WAV): a number only, for the /command log.
    timing.current.clipKb = Math.round(blob.size / 102.4) / 10;
    timing.current.opus = blob.type === "audio/ogg" ? 1 : 0;
    // Lines said from the screen's own copy since the page loaded (lib/kioskSpeechMemory.ts).
    timing.current.keptSpeech = kioskKeptSpeechPlays();
    let actions: VoiceAction[] = [];
    try {
      // An early transcription of this same clip (nothing was said after it) is used as is.
      const transcribedAt = performance.now();
      const transcribed = await (early ? early.result : startTranscribe(blob, controller.signal));
      const transcript = transcribed.body;
      // Early: only the time still waited after the turn ended.
      timing.current.transcribeMs = early ? performance.now() - transcribedAt : transcribed.ms;
      if (early && !early.live) timing.current.earlyTranscribe = 1;
      if (stale()) return;
      if (!transcribed.ok) {
        finish({ kind: "error", title: "Sorry", message: transcript?.error ?? "I couldn't understand that. Try again." }, []);
        return;
      }
      const text = (transcript?.text ?? "").trim();
      // Heard without the name, right after a reply that asked something.
      const inFollowUp = followUps.current > 0;
      // How the turn after a wake went, for the "woke too often" pause (only false wakes count).
      const wakeTurn = (outcome: "false" | "real") => { if (fromWake.current && !inFollowUp) wakeTurnWas(outcome); };
      if (!text && (inFollowUp || fromWake.current)) {
        // Woken by mistake, or a clatter in the follow-up listen, and what followed wasn't words: go quiet.
        wakeTurn("false");
        closeRef.current();
        return;
      }
      if (!text) {
        finish({ kind: "error", title: "I didn't catch that", message: "Tap the microphone and try again, a little closer to the screen." }, []);
        return;
      }
      if (stale()) return;
      // "Thanks", "got it", "good night": the conversation is over. Nothing to send.
      // ("Pause the music, thanks" is a command; after a question a bare "okay" is an answer.)
      if (closesConversation(text, inFollowUp && lastAsked.current)) {
        // "Got it" / "okay" to a ringing timer (its name said over the alarm) ends the ringing.
        const ringingNow = timers.current.timers.filter(timer => timer.endsAt <= Date.now());
        ringingNow.forEach(timer => timers.current.remove(timer.id));
        // Only a goodbye right after the name: no request. Counts as a false
        // wake, since transcription makes "Thank you." of a TV or noise.
        wakeTurn(ringingNow.length ? "real" : "false");
        closeRef.current();
        void playChime("bye");
        return;
      }
      // In a follow-up, talk that's plainly for someone else ("Mom, can I…") or
      // the TV: end it quietly, nothing sent, nothing said.
      // Right after a wake too: a TV's "thanks for watching" isn't a request.
      if ((inFollowUp || fromWake.current) && notForScreen(text)) {
        wakeTurn("false");
        closeRef.current();
        return;
      }
      // Show what was heard before anything happens.
      setPhase({ kind: "thinking", heard: text, since: Date.now() });
      // "Got it": a soft note now that the words are in and they're a request
      // (turns that close quietly or say goodbye returned above). Not 10 pm–6 am.
      // In a follow-up the server may still decide the words weren't for the
      // screen (the TV, people talking), so there it waits for /command's answer.
      const cueAllowed = !isQuietHour(new Date());
      if (cueAllowed && !inFollowUp) playHeardCue();
      const commanded = await fetch("/api/kiosk/voice/command", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // The running timers, so "how long is left" or "make it 15" can be answered.
        // speakAhead: true when the screen can play the server's voice (sound isn't locked), so making it now isn't
        // wasted; "check" when the tablet's own voice speaks, so the server only checks the reply ahead (kioskSpeakAhead).
        // followUp: heard without the name after a reply; words that aren't for the screen then end it quietly.
        // early: this screen can say an answer's first sentence while the rest is written (the rest comes from /voice/lookup).
        // speaker: on the turn right after the wake name only, whose taught voice it most likely was (an opaque key).
        body: JSON.stringify({ text, timezone: timeZone, timers: describeTimers(timers.current.timers), speakAhead: kioskSpeakAhead(), lastPlace: readLastPlace(), timing: timing.current, followUp: inFollowUp, early: true, speaker: !inFollowUp && fromWake.current ? speakerForWake(wakeAt.current) ?? undefined : undefined }),
        signal: controller.signal,
      });
      let result = await commanded.json().catch(() => null) as (CommandResponse & { error?: string }) | null;
      if (stale()) {
        // It may already have happened on the server; show the change, but say nothing.
        if (result?.action?.done === true || result?.actions?.some(item => item.done === true)) onChanged();
        return;
      }
      if (!commanded.ok || !result) {
        finish({ kind: "error", title: "Sorry", message: result?.error ?? "Something went wrong. Try again." }, []);
        return;
      }
      // Not for the screen (the server or its AI decided, in a follow-up): end quietly.
      if (result.action.type === "not_for_me") {
        wakeTurn("false");
        closeRef.current();
        return;
      }
      if (cueAllowed && inFollowUp) playHeardCue();
      // Nothing understood it: after a wake, most likely a false one. Anything else was a real request.
      wakeTurn(result.action.type === "not_understood" ? "false" : "real");
      // Looking something up online: say "Let me look that up" now, then wait
      // for the answer, which is said after it (speak() queues), never over it.
      // The same for an answer's first sentence, sent while the rest was still
      // being written: the rest comes the same way, and only it is said next.
      let startedAnswer: { text: string; said: Promise<void> } | undefined;
      if (typeof result.action.pending === "string") {
        const endedAt = turnEndedAt.current;
        turnEndedAt.current = null;
        const first = speak(result.reply, "voice", at => { if (endedAt !== null) lastFirstAudio.current = at - endedAt; });
        if (result.action.type !== "lookup") startedAnswer = { text: result.reply, said: first };
        const answered = await fetch("/api/kiosk/voice/lookup", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: result.action.pending }),
          signal: controller.signal,
        });
        result = await answered.json().catch(() => null) as (CommandResponse & { error?: string }) | null;
        if (stale()) {
          // An earlier round may have done something; show the change, but say nothing.
          if (result?.action?.done === true || result?.actions?.some(item => item.done === true)) onChanged();
          return;
        }
        if (!answered.ok || !result) {
          // Its first sentence is already being said: that's the answer, not an error.
          if (startedAnswer) finish({ kind: "result", heard: text, reply: startedAnswer.text, ok: true, doing: false, expects: false }, [], startedAnswer);
          else finish({ kind: "error", title: "Sorry", message: result?.error ?? "Something went wrong. Try again." }, []);
          return;
        }
      }
      const action = result.action;
      let reply = result.reply;
      // "Turn it off in 20 minutes": the screen remembers when, and pauses the music then.
      for (const item of [action, ...(result.actions ?? [])]) {
        if (item.type === "music.sleep" && typeof item.seconds === "number") {
          try { window.localStorage.setItem(MUSIC_OFF_KEY, String(Date.now() + item.seconds * 1000)); } catch { /* private mode */ }
        }
      }
      // "Show me the sport court": the camera view opens over the screen (KioskCameraView).
      showCameraFromVoice([action, ...(result.actions ?? [])]);
      // "Make a coloring page of …": Kids → Coloring draws it (and checks the words again).
      coloringFromVoice([action, ...(result.actions ?? [])]);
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
      const doing = actions.some(item => DOING.test(item.type)) || action.type === "done";
      // The screen's own timer wording never asks anything; otherwise the server says.
      const expects = reply === result.reply && replyExpectsAnswer(reply, result.expectsReply);
      // After an early first sentence, only what carries on from it is said (restAfterSaid).
      finish({ kind: "result", heard: result.heard || text, reply, ok, doing, expects }, actions, startedAnswer);
    } catch {
      if (stale()) return;
      finish({ kind: "error", title: "No connection", message: "I couldn't reach HomeHub. Check the internet and try again." }, actions);
    } finally {
      if (inFlight.current === controller) inFlight.current = null;
    }
  }, [finish, onChanged, runTimerAction, timeZone]);

  const stopRef = useRef<() => void>(() => undefined);
  const stop = useCallback(() => stopRef.current(), []);

  const listen = useCallback(async (options: { followUp?: string; windowMs?: number } = {}) => {
    const followUp = options.followUp;
    const followUpWindow = options.windowMs ?? FOLLOW_UP_MS;
    if (!followUp && (phase.kind === "starting" || phase.kind === "listening" || phase.kind === "thinking")) return;
    // A new conversation (the name or a tap, not a follow-up) gets its own follow-ups.
    if (!followUp) { followUps.current = 0; pendingTab.current = null; conversationAsker.current = 0; }
    cancelled.current = false;
    gaveUp.current = false;
    run.current += 1;
    stopSpeaking();
    setPhase({ kind: "starting", followUp });
    const listenAt = performance.now();
    const wake = followUp ? null : recentWake();
    if (!followUp) fromWake.current = wake !== null;
    if (!followUp) wakeAt.current = wake?.at ?? null;
    timing.current = lastFirstAudio.current !== null ? { lastFirstAudioMs: lastFirstAudio.current } : {};
    if (!followUp) noteTurnStart(wake !== null);
    // voiceFitForWake: how close the taught voices came on this wake (numbers only).
    Object.assign(timing.current, wakeStats(), { viaWake: wake ? 1 : 0 }, (wake ? voiceFitForWake(wake.at) : null) ?? {});
    lastFirstAudio.current = null;
    turnEndedAt.current = null;
    // A voice or style just changed in Settings is heard from this conversation's first reply.
    if (!followUp) refreshSpeechChoice();
    // Have the server fetch what an answer might need while they're still talking (reads only, nothing paid).
    void fetch("/api/kiosk/voice/warm", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // speech: the screen will play the server's voice, so its connection can be opened now too.
      body: JSON.stringify({ timezone: timeZone, speech: kioskSpeakAhead() === true }),
    }).catch(() => undefined);
    // Quiet the music for the whole conversation, alongside listening (never waited on);
    // each follow-up keeps it down a little longer.
    if (!musicLowered.current) {
      musicLowered.current = lowerMusic();
      musicLoweredAt.current = Date.now();
      // Something was lowered or paused: music was playing in the house.
      void musicLowered.current.then(how => { if (how) noteMusicPlaying(true); });
    }
    else void musicLowered.current.then(how => { if (how === "ducked") void lowerMusic(); });

    // Watch the sound level so the clip ends when the person stops talking.
    const startedAt = Date.now();
    // Live transcription (shared microphone, Opus only): the words while they
    // talk, a segment at each pause (lib/kioskLiveTurn.ts). While it works,
    // no early tries are sent; if it fails, the turn carries on as before.
    let live: LiveStream | null = null;
    let liveTurn: LiveTurn | null = null;
    // What counts as talking follows the room (a fan, lowered music, a voice from across the
    // kitchen) and, in a busy room, the voice of whoever asked (lib/kioskTurnListener.ts).
    const listener = new TurnListener({
      kind: followUp ? "followUp" : wake ? "wake" : "tap",
      startedAt,
      noSpeechMs: followUp ? followUpWindow : wake ? WAKE_NO_SPEECH_MS : NO_SPEECH_MS,
      liveWorks: () => live !== null && liveTurn !== null && live.usable(),
      askerLevel: followUp ? conversationAsker.current : 0,
    });
    /** Why recording stopped (numbers only, `turnEnd` in the report); the first reason set wins. */
    const endedBy = (why: TurnEndWhy) => { timing.current.turnEnd ??= TURN_END[why]; };
    /** A busy room's request (the busy cut, or the asker done while others talk): the turn ended with just these words. */
    let busyText: string | null = null;
    // End of turn (shared microphone only): an early transcription of the clip so far.
    let early: { lastLoud: number; result: Promise<Transcribed>; controller: AbortController } | null = null;
    let earlyTries = 0;
    let peek: (() => Blob | null) | null = null;
    let endNow: (() => void) | null = null;
    /** Called when a segment arrives or the stream fails (set once the turn has ended). */
    let liveChanged: (() => void) | null = null;
    /** How far into the recording (ms, pre-roll included) the latest reading ends. */
    let audioAt = 0;
    const liveWorks = () => live !== null && liveTurn !== null && live.usable();
    const noteLiveFailure = () => {
      const code = live?.failure();
      if (code) timing.current.liveFallback = code;
    };
    const endLive = () => {
      if (!live) return;
      timing.current.liveCount = liveStreamsOpened();
      const { sentMs, readyMs } = live.stats();
      timing.current.liveSecs = Math.round(sentMs / 100) / 10;
      if (readyMs !== null) timing.current.liveReadyMs = readyMs;
      if (liveTurn) timing.current.liveSegments = liveTurn.asked;
      noteLiveFailure();
      live.end();
      live = null;
    };
    const dropEarly = () => {
      early?.controller.abort();
      early = null;
      listener.quietOverride = 0;
    };
    const tryEarly = (now: number) => {
      if (liveWorks()) return;
      if (!peek || !earlyTryDue({ now, lastLoud: listener.lastLoud, firstLoud: listener.firstLoud, tries: earlyTries, inFlight: early !== null })) return;
      const clip = peek();
      if (!clip) return;
      earlyTries += 1;
      const controller = new AbortController();
      const mine = { lastLoud: listener.lastLoud, result: startTranscribe(clip, controller.signal), controller };
      // A failed early try just means waiting for the usual silence.
      mine.result.catch(() => undefined);
      early = mine;
      void mine.result.then(result => {
        if (early !== mine || !result.ok) return;
        const end = turnEnd(result.body?.text ?? "");
        if (end === "finished") { timing.current.earlyEnd = 1; endedBy("early"); endNow?.(); }
        else if (end === "unfinished") listener.quietOverride = UNFINISHED_SILENCE_MS;
      }, () => { if (early === mine) early = null; });
    };
    /** One reading of the sound level (ms: how much sound it covers). True: stop now. */
    const hear = (level: number, ms: number, atMs?: number): boolean => {
      const now = Date.now();
      if (atMs !== undefined) audioAt = atMs;
      const heard = listener.hear(level, ms, now, audioAt);
      // Talking again: what was sent early isn't the whole thing.
      if (heard.again && early) {
        dropEarly();
        timing.current.earlyDropped = (timing.current.earlyDropped ?? 0) + 1;
      }
      if (heard.started) {
        setPhase({ kind: "listening", startedAt, heardSound: true, followUp });
        // Live audio starts now: a tap or wake turn from its start (the sound after
        // the name included), a follow-up from just before its talking began.
        live?.send(followUp ? Math.max(0, listener.loudRunFrom - LIVE_LEAD_MS) : 0);
      }
      if (heard.end === null) {
        if (listener.speechSeen) tryEarly(now);
        return false;
      }
      endedBy(heard.end);
      if (heard.end === "nobody") {
        gaveUp.current = true;
        return true;
      }
      if (heard.end === "busy" || heard.end === "askerDone") {
        busyText = listener.busyText;
        if (heard.end === "busy") timing.current.busyCut = 1;
      }
      // When they stopped: the asker's own last words in a room that kept talking, else the last talking heard.
      timing.current.speechEndMs = heard.end === "askerDone" ? listener.askerQuietMs(now) : now - listener.lastLoud;
      return true;
    };
    /**
     * The turn is over and the stream works: its words, once the last segment
     * is back. If they aren't back within LIVE_HEDGE_MS (or the stream fails
     * meanwhile), the clip is transcribed as before too, and whichever answers
     * first is used.
     */
    const liveWords = (clip: Blob): { result: Promise<Transcribed>; controller: AbortController; live: true } => {
      const controller = new AbortController();
      const endedAt = turnEndedAt.current ?? performance.now();
      // A busy room's request is already in hand; the chatter after it isn't asked for.
      if (busyText !== null) {
        timing.current.live = 1;
        timing.current.liveWordsAfterEndMs = 0;
        endLive();
        return { result: Promise.resolve({ ok: true, body: { text: busyText }, ms: 0 }), controller, live: true };
      }
      liveTurn?.finish();
      const result = new Promise<Transcribed>((resolve, reject) => {
        let settled = false;
        let hedged = false;
        const settle = () => { settled = true; liveChanged = null; window.clearTimeout(hedgeTimer); };
        const hedge = () => {
          if (settled || hedged) return;
          hedged = true;
          startTranscribe(clip, controller.signal).then(answer => {
            if (settled) return;
            settle();
            timing.current.live = 0;
            if (live?.usable()) live.fail(LIVE_FALLBACK.slow);
            noteLiveFailure();
            endLive();
            resolve(answer);
          }, error => {
            if (settled) return;
            settle();
            endLive();
            reject(error);
          });
        };
        const check = () => {
          if (settled) return;
          const words = live?.usable() ? liveTurn?.words() ?? null : null;
          if (words !== null) {
            settle();
            timing.current.live = 1;
            timing.current.liveWordsAfterEndMs = Math.round(performance.now() - endedAt);
            endLive();
            // The clip's transcription, if it was asked for, isn't needed now.
            if (hedged) controller.abort();
            resolve({ ok: true, body: { text: words }, ms: 0 });
            return;
          }
          if (!live?.usable()) hedge();
        };
        liveChanged = check;
        const hedgeTimer = window.setTimeout(hedge, LIVE_HEDGE_MS);
        check();
      });
      return { result, controller, live: true };
    };
    const done = (clip: Blob | null) => {
      recorder.current = null;
      const { speechSeen } = listener;
      if (speechSeen) {
        turnEndedAt.current = performance.now() - (timing.current.speechEndMs ?? 0);
        // Stopped by hand (Talk tapped) if nothing else ended it.
        endedBy("stopped");
        timing.current.turnMs = Date.now() - startedAt;
      }
      // This conversation's follow-ups listen for the same voice.
      conversationAsker.current = listener.askerLevel() || conversationAsker.current;
      // Kept only if nothing was said after it.
      const kept = early && early.lastLoud === listener.lastLoud ? early : null;
      if (!kept) dropEarly();
      if (cancelled.current) { kept?.controller.abort(); endLive(); return; }
      if (clip && !gaveUp.current && (busyText !== null || liveWorks())) {
        if (busyText !== null || live?.ready()) {
          void handleClip(clip, liveWords(clip));
          return;
        }
        // Still connecting to OpenAI when the turn ended: the clip is quicker.
        live?.fail(LIVE_FALLBACK.slow);
      }
      endLive();
      if (gaveUp.current || !clip) {
        kept?.controller.abort();
        // Nobody followed up, or nobody spoke after the name (a false wake): go quiet, like a smart speaker does.
        if (wake && !followUp) wakeTurnWas("false");
        if (followUp || wake) {
          setPhase({ kind: "idle" });
          showPendingTab();
          void resumeMusic();
          return;
        }
        finish({ kind: "error", title: "I didn't hear anything", message: "Tap Talk and start speaking right away, close to the screen." }, []);
        return;
      }
      void handleClip(clip, kept ?? undefined);
    };

    // The wake listener already has the microphone open: record from it. No second
    // getUserMedia (slow on Android), and the words said right after the name, while
    // it was being recognised, are kept.
    if (sharedMicLive()) {
      const preRollMs = wake ? Math.min(1_000, Math.max(0, performance.now() - wake.at + (wake.spotLagMs ?? 0))) : 0;
      let stopped = false;
      let lastChunk = performance.now();
      const shared = recordSharedMic({
        preRollMs,
        maxMs: MAX_RECORD_MS,
        onLevel: (level, ms, atMs) => { lastChunk = performance.now(); if (!stopped && hear(level, ms, atMs)) recorder.current?.stop(); },
        onPacket: (data, atMs) => live?.packet(data, atMs),
      });
      peek = () => shared.peek();
      if (liveTranscribeWanted()) {
        if (!shared.opus) {
          timing.current.liveFallback = LIVE_FALLBACK.noOpus;
        } else {
          live = openLiveStream({
            onSegment: (n, text) => { liveTurn?.segment(n, text); liveChanged?.(); },
            onChange: () => { if (live && !live.usable()) noteLiveFailure(); liveChanged?.(); },
          });
          // Only the connection to HomeHub opens now; OpenAI's side opens, and audio goes, once someone is heard.
          liveTurn = new LiveTurn(n => live?.commit(n));
          listener.attachLive(liveTurn);
        }
      }
      endNow = () => {
        if (stopped) return;
        timing.current.speechEndMs = Date.now() - listener.lastLoud;
        recorder.current?.stop();
      };
      // The wake listener's microphone stopped (a burst pause, quiet hours, the page hidden),
      // or the 10 s cap: stop too. Nobody was heard talking by then: send nothing (only the pre-roll would go).
      const giveUp = (why: TurnEndWhy) => {
        if (!listener.speechSeen) gaveUp.current = true;
        else endedBy(why);
        recorder.current?.stop();
      };
      const watchdog = window.setInterval(() => { if (performance.now() - lastChunk > 500) giveUp("micGone"); }, 250);
      recorder.current = {
        stop() {
          if (stopped) return;
          stopped = true;
          window.clearInterval(watchdog);
          if (stopTimer.current !== null) window.clearTimeout(stopTimer.current);
          stopTimer.current = null;
          void shared.stop().then(clip => done(cancelled.current ? null : clip));
        },
      };
      stopTimer.current = window.setTimeout(() => giveUp("cap"), MAX_RECORD_MS);
      if (wake) {
        timing.current.spotLagMs = wake.spotLagMs ?? 0;
        timing.current.wakeToRecordMs = listenAt - wake.at;
        noteWakeTiming({ spotMs: wake.spotLagMs ?? 0, chimeMs: 0, recordingMs: performance.now() - wake.at, load: null });
      }
      setPhase({ kind: "listening", startedAt, heardSound: false, followUp });
      return;
    }

    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
      setPhase({ kind: "error", micProblem: true, title: "Voice isn't available here", message: "This browser can't record from the microphone. Voice needs a secure (https) page in a current browser." });
      return;
    }
    let media: MediaStream;
    try {
      media = await openMicrophone();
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
    recorder.current = { stop: () => { if (rec.state === "recording") rec.stop(); } };
    const chunks: Blob[] = [];
    rec.ondataavailable = event => { if (event.data.size > 0) chunks.push(event.data); };
    rec.onstop = () => {
      releaseMic();
      done(new Blob(chunks, { type: rec.mimeType || mimeType || "audio/webm" }));
    };

    try {
      const context = new AudioContext();
      const analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      context.createMediaStreamSource(media).connect(analyser);
      const samples = new Float32Array(analyser.fftSize);
      let lastCheck = performance.now();
      const check = () => {
        analyser.getFloatTimeDomainData(samples);
        let sum = 0;
        for (const sample of samples) sum += sample * sample;
        const now = performance.now();
        const stop = hear(Math.sqrt(sum / samples.length), now - lastCheck);
        lastCheck = now;
        if (stop) { recorder.current?.stop(); return; }
        if (meter.current) meter.current.frame = requestAnimationFrame(check);
      };
      meter.current = { context, frame: requestAnimationFrame(check) };
    } catch {
      meter.current = null; // No level meter: the 10-second limit or a tap ends it.
    }

    rec.start();
    stopTimer.current = window.setTimeout(() => {
      if (rec.state !== "recording") return;
      if (listener.speechSeen) endedBy("cap");
      rec.stop();
    }, MAX_RECORD_MS);
    setPhase({ kind: "listening", startedAt, heardSound: false, followUp });
  }, [finish, handleClip, phase.kind, releaseMic, resumeMusic, showPendingTab, timeZone]);
  listenRef.current = listen;

  const phaseKind = useRef(phase.kind);
  phaseKind.current = phase.kind;
  const close = useCallback(() => {
    // Woken, and someone closed Talk before anything came of it: a false wake (lib/kioskWakeBurst.ts).
    // Turns that end by themselves have reported already, so this changes nothing for them; a failed
    // request (the error card) still counts as neither.
    const open = phaseKind.current === "starting" || phaseKind.current === "listening" || phaseKind.current === "thinking";
    if (fromWake.current && followUps.current === 0 && open) wakeTurnWas("false");
    cancelled.current = true;
    run.current += 1;
    inFlight.current?.abort();
    inFlight.current = null;
    recorder.current?.stop();
    releaseMic();
    // Closed by hand: don't say the reply after all (a reminder still gets said).
    stopSpeaking("voice");
    setPhase({ kind: "idle" });
    showPendingTab();
    void resumeMusic();
  }, [releaseMic, resumeMusic, showPendingTab]);
  closeRef.current = close;

  // Done talking: send the clip. Still getting the mic ready: there's nothing to send, so cancel.
  stopRef.current = () => {
    // Waiting for a follow-up and nobody has spoken: tapping just closes it.
    if (phase.kind === "listening" && phase.followUp !== undefined && !phase.heardSound) { close(); return; }
    if (recorder.current) recorder.current.stop();
    else if (phase.kind === "starting") close();
  };

  // A sleep timer ("turn it off in 20 minutes") pauses the music when it's up, even after a reload.
  useEffect(() => {
    const check = () => {
      let at = 0;
      try { at = Number(window.localStorage.getItem(MUSIC_OFF_KEY) ?? 0); } catch { return; }
      if (!at || Date.now() < at) return;
      try { window.localStorage.removeItem(MUSIC_OFF_KEY); } catch { /* nothing to do */ }
      // Long overdue (the screen was off): don't stop music someone started since.
      if (Date.now() - at < 10 * 60_000) void postMusic("pause").then(ok => { if (ok) noteMusicPlaying(false); });
    };
    check();
    const timer = window.setInterval(check, 10_000);
    return () => window.clearInterval(timer);
  }, []);

  // Results close themselves after a while so the screen goes back to normal.
  // Problems stay up longer, so there's time to read them.
  useEffect(() => {
    if (phase.kind !== "result" && phase.kind !== "error") return;
    // Long answers stay up while they're read out (about 15 characters a second), plus a moment.
    // (Results normally close sooner, once their speech ends; this is the backstop.)
    const closeAfter = phase.kind === "error" ? (phase.micProblem ? FIX_CLOSE_MS : ERROR_CLOSE_MS) : Math.max(RESULT_CLOSE_MS, 4_000 + phase.reply.length * 70);
    const timer = window.setTimeout(() => setPhase({ kind: "idle" }), closeAfter);
    return () => window.clearTimeout(timer);
  }, [phase]);

  return { phase, listen, stop, close };
}

/** The big Talk button in the bottom bar. */
export function VoiceButton({ wake, ...props }: { phase: Phase; onListen: () => void; onStop: () => void; compact?: boolean; wake?: ReactNode; wakeLabel?: string | null }) {
  // The wake dot and its note sit over the button, beside it in the page: the
  // note can hold its own "Try again" button, which can't be inside this one.
  return (
    <div className="relative grid min-w-0 grid-cols-[minmax(0,1fr)]">
      <TalkButton {...props} />
      {wake}
    </div>
  );
}

function TalkButton({ phase, onListen, onStop, compact = false, wakeLabel }: { phase: Phase; onListen: () => void; onStop: () => void; compact?: boolean; wakeLabel?: string | null }) {
  // Listening for a follow-up: the screen stays as it is, and only the button glows.
  const followUp = (phase.kind === "listening" || phase.kind === "starting") && phase.followUp !== undefined;
  const listening = (phase.kind === "listening" || phase.kind === "starting") && !followUp;
  if (followUp) {
    const talking = phase.kind === "listening" && phase.heardSound;
    return (
      <button
        type="button"
        data-kiosk-talk=""
        onClick={onStop}
        aria-label={talking ? "Listening. Tap when you're done." : "Listening for anything else. Tap to stop."}
        className={`relative flex items-center justify-center rounded-[1.5rem] font-semibold text-white ${compact
          ? "min-h-14 flex-col gap-0.5 text-sm min-[900px]:flex-row min-[900px]:gap-2 min-[900px]:text-base"
          : "min-h-[3.75rem] flex-col gap-0.5 text-base"} bg-gradient-to-br from-violet-600 to-primary shadow-lg dark:to-violet-800 shadow-primary/50 transition-transform active:scale-95`}
      >
        {/* The ring draws 4px outside the button: clear of the bar's edge and the next tab. */}
        <span className={`absolute inset-0 rounded-[1.5rem] ring-4 ${talking ? "ring-rose-400/80" : "ring-primary/50"} motion-safe:animate-pulse`} />
        <Mic className={compact ? "h-5 w-5 min-[900px]:h-6 min-[900px]:w-6" : "h-6 w-6"} />
        {/* Longer than "Talk": kept off the button's edges, a size smaller on narrow screens. */}
        <span className={`max-w-full px-2 text-center leading-tight ${compact ? "" : "text-[clamp(0.875rem,2.5vw,1.125rem)]"}`}>{talking ? "Listening…" : "I'm listening"}</span>
      </button>
    );
  }
  return (
    <button
      type="button"
      data-kiosk-talk=""
      onClick={listening ? onStop : onListen}
      aria-label={listening ? "Stop listening" : wakeLabel ? `Talk to the screen. ${wakeLabel}` : "Talk to the screen"}
      aria-pressed={listening}
      className={`relative flex items-center justify-center rounded-[1.5rem] font-semibold text-white ${compact
        ? "min-h-14 flex-col gap-0.5 text-sm min-[900px]:flex-row min-[900px]:gap-2 min-[900px]:text-base"
        : "min-h-[3.75rem] flex-col gap-0.5 text-base"} shadow-md transition-transform active:scale-95 ${listening
        ? "bg-rose-600 shadow-rose-600/40"
        : "bg-gradient-to-br from-violet-600 to-primary shadow-primary/30 dark:to-violet-800"}`}
    >
      {listening && <span className="absolute inset-0 rounded-[1.5rem] ring-4 ring-rose-400/70 motion-safe:animate-pulse" />}
      {listening
        ? <Square className={compact ? "h-5 w-5 fill-current min-[900px]:h-6 min-[900px]:w-6" : "h-7 w-7 fill-current"} />
        : <Mic className={compact ? "h-5 w-5 min-[900px]:h-6 min-[900px]:w-6" : "h-6 w-6"} />}
      {listening ? "Stop" : "Talk"}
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
  return <p className="h-9 text-xl text-muted-foreground">{waited < 4_000 ? "Thinking…" : "Still thinking, one moment…"}</p>;
}

const EXAMPLES = ["“Set a timer for 10 minutes”", "“Pause the music”", "“What's on today?”", "“Do I need a jacket?”"];

/**
 * The sheet that says, unmistakably, when the screen is listening, what it
 * heard, and what it did.
 */
/**
 * While it listens for a follow-up, the answer stays readable for a moment
 * (it was just spoken; someone may look up a second late). It doesn't dim
 * the screen or take taps, and it goes once someone talks or after a moment.
 */
function FollowUpAnswer({ text, hide, compact }: { text: string; hide: boolean; compact: boolean }) {
  const [shown, setShown] = useState(true);
  useEffect(() => {
    const timer = window.setTimeout(() => setShown(false), Math.max(ANSWER_LINGER_MS, Math.min(5_000, text.length * 40)));
    return () => window.clearTimeout(timer);
  }, [text]);
  if (!shown || hide || !text) return null;
  return (
    // Sits above the bottom bar (about 114px tall with its margin, 106px compact) with room
    // for the Talk button's ring. The clamp is on the text, not the padded card, so a
    // fourth line can't show through the padding.
    <div className={`pointer-events-none fixed inset-x-0 ${compact ? "bottom-32" : "bottom-36"} z-40 flex justify-center px-6`} aria-hidden="true">
      <div className={`max-w-3xl rounded-[1.75rem] bg-card/95 text-center font-serif font-medium leading-tight text-foreground shadow-2xl ${compact ? "px-6 py-3 text-xl" : "px-8 py-4 text-2xl"}`}>
        <p className="break-words">{text}</p>
      </div>
    </div>
  );
}

/**
 * The Talk sheet, plus the camera view voice can open ("show me the sport
 * court"). The camera view lives here so it is on the wall screen wherever
 * Talk is, with nothing to wire up in pages/Kiosk.tsx.
 */
export function VoiceSheet(props: Parameters<typeof TalkSheet>[0]) {
  return (
    <>
      <TalkSheet {...props} />
      <KioskCameraHost />
    </>
  );
}

function TalkSheet({ phase, onStop, onClose, onRetry, compact = false }: {
  phase: Phase; onStop: () => void; onClose: () => void; onRetry: () => void;
  /** A short window: smaller type and buttons so the sheet fits under the top of the screen. */
  compact?: boolean;
}) {
  if (phase.kind === "idle") return null;
  const listening = phase.kind === "listening" || phase.kind === "starting";
  // Waiting a few seconds for a follow-up: no sheet, the screen goes back to how it
  // was and only the Talk button glows ("I'm listening") under the question.
  if (listening && phase.followUp !== undefined) {
    return <FollowUpAnswer key={phase.followUp} text={phase.followUp} hide={phase.kind === "listening" && phase.heardSound} compact={compact} />;
  }
  const action = compact ? "min-h-12 px-7 text-lg" : "min-h-14 px-8 text-xl";
  const gap = compact ? "gap-3" : "gap-5";
  return (
    <div className="fixed inset-0 z-40 flex items-end bg-black/50 backdrop-blur-sm" onClick={onClose}>
      <div
        role="dialog"
        aria-label="Voice"
        aria-live="polite"
        // A problem goes away with a tap anywhere (its buttons still work).
        onClick={event => { if (phase.kind !== "error") event.stopPropagation(); }}
        className={`relative w-full rounded-t-[2.25rem] text-center ${compact ? "px-8 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-6" : "px-10 pb-[max(2rem,env(safe-area-inset-bottom))] pt-8"} shadow-2xl ${listening
          ? "bg-gradient-to-b from-rose-600 to-rose-700 text-white"
          : "bg-card text-foreground"}`}
      >
        <button type="button" onClick={onClose} aria-label="Close" className={`absolute flex items-center ${compact ? "right-4 top-4 h-12 w-12" : "right-6 top-6 h-14 w-14"} justify-center rounded-full ${listening ? "active:bg-white/15" : "active:bg-muted"}`}>
          <X className="h-7 w-7" />
        </button>

        {listening && (
          <div className={`flex flex-col items-center ${compact ? "gap-3" : "gap-5"}`}>
            <button type="button" onClick={onStop} aria-label="Done talking" className={`relative flex items-center justify-center ${compact ? "h-28 w-28" : "h-36 w-36"}`}>
              <span className="absolute inset-0 rounded-full bg-white/20 motion-safe:animate-ping" />
              <span className="absolute inset-3 rounded-full bg-white/25" />
              <span className={`relative flex items-center justify-center rounded-full bg-white text-rose-600 shadow-2xl ${compact ? "h-20 w-20" : "h-24 w-24"}`}>
                <Mic className={compact ? "h-10 w-10" : "h-12 w-12"} />
              </span>
            </button>
            <p className={`font-serif font-medium ${compact ? "text-2xl" : "text-3xl"}`}>{phase.kind === "starting" ? "Getting ready…" : "Listening…"}</p>
            <p className={`font-medium text-white/85 ${compact ? "text-lg" : "text-xl"}`}>
              {phase.kind === "listening" && phase.heardSound ? "Tap when you're done, or just stop talking." : "Say what you'd like."}
            </p>
            {phase.kind === "listening" && <Countdown startedAt={phase.startedAt} />}
            {!(phase.kind === "listening" && phase.heardSound) && (
              <ul className={`flex flex-wrap justify-center gap-2 text-white/85 ${compact ? "text-base" : "text-lg"}`}>
                {EXAMPLES.map(example => <li key={example} className={`rounded-full bg-white/15 px-4 ${compact ? "py-1" : "py-2"}`}>{example}</li>)}
              </ul>
            )}
          </div>
        )}

        {phase.kind === "thinking" && (
          <div className={`flex flex-col items-center ${compact ? "gap-3 py-2" : "gap-5 py-3"}`}>
            <Loader2 className={`animate-spin text-primary ${compact ? "h-12 w-12" : "h-16 w-16"}`} />
            {phase.heard ? (
              <>
                <p className="text-sm font-semibold uppercase tracking-[0.14em] text-muted-foreground">I heard</p>
                <p className={`line-clamp-2 font-serif font-medium leading-tight ${compact ? "text-2xl" : "text-3xl"}`}>“{phase.heard}”</p>
                <ThinkingNote since={phase.since} />
              </>
            ) : (
              <p className={`font-serif font-medium ${compact ? "text-2xl" : "text-3xl"}`}>One moment…</p>
            )}
          </div>
        )}

        {phase.kind === "result" && (
          <div className={`flex flex-col items-center py-2 ${gap}`}>
            <p className="text-sm font-semibold uppercase tracking-[0.14em] text-muted-foreground">I heard</p>
            {/* Sized by the narrower of width and height, so a long heard line plus a long reply
                still fits on a small portrait screen (it overflowed the top at 600×960). What was
                heard is capped at four lines: the reply is what matters. */}
            <p className={`line-clamp-4 font-serif font-normal leading-tight text-muted-foreground ${compact ? "text-xl" : "text-[clamp(1.25rem,min(4vw,3.6vh),1.75rem)]"}`}>“{phase.heard}”</p>
            <p className={`max-w-3xl font-serif font-medium leading-tight ${phase.reply.length > 140
              ? (compact ? "text-xl" : "text-[clamp(1.25rem,min(4vw,3.4vh),1.5rem)]")
              : (compact ? "text-2xl" : "text-[clamp(1.5rem,min(5.5vw,4.8vh),1.875rem)]")} ${phase.ok ? "" : "text-amber-700 dark:text-amber-400"}`}>{phase.reply}</p>
            <div className={`flex gap-4 ${compact ? "mt-1" : "mt-4"}`}>
              <button type="button" onClick={onRetry} className={`flex items-center gap-3 rounded-full bg-primary ${action} font-semibold text-primary-foreground shadow-lg shadow-primary/30`}>
                <Mic className="h-6 w-6" /> Ask again
              </button>
              <button type="button" onClick={onClose} className={`rounded-full border-2 border-border ${action} font-semibold active:bg-muted`}>Done</button>
            </div>
          </div>
        )}

        {phase.kind === "error" && (
          <div className={`flex flex-col items-center py-2 ${gap}`}>
            {phase.micProblem
              ? <MicOff className={`text-destructive ${compact ? "h-12 w-12" : "h-16 w-16"}`} />
              : <AlertCircle className={`text-amber-600 ${compact ? "h-12 w-12" : "h-16 w-16"}`} />}
            <p className={`font-serif font-semibold ${compact ? "text-2xl" : "text-3xl"}`}>{phase.title}</p>
            <p className={`max-w-2xl text-muted-foreground ${compact ? "text-lg" : "text-xl"}`}>{phase.message}</p>
            <div className={`flex gap-4 ${compact ? "mt-1" : "mt-4"}`}>
              <button type="button" onClick={event => { event.stopPropagation(); onRetry(); }} className={`flex items-center gap-3 rounded-full bg-primary ${action} font-semibold text-primary-foreground shadow-lg shadow-primary/30`}>
                <RotateCcw className="h-6 w-6" /> Try again
              </button>
              <button type="button" onClick={event => { event.stopPropagation(); onClose(); }} className={`rounded-full border-2 border-border ${action} font-semibold active:bg-muted`}>Close</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
