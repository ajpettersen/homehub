// Sounds and speech for the wall screen. Browsers keep audio off until the
// page has been touched once (Fully Kiosk Browser can skip that with its
// autoplay setting), so `unlockKioskAudio` runs on every tap.

import { TIMER_ALARM_DEFAULTS, type TimerAlarmSound, type TimerAlarmVolume } from "@/lib/kioskTimerAlarm";
import { noteSpeechVoice, rememberSpeech, rememberedSpeech, resetSpeechMemory } from "@/lib/kioskSpeechMemory";
import { deviceVoiceAvailable, sayOnTablet, stopTablet, tabletVoiceInUse, tabletVoiceReady } from "@/lib/deviceSpeech";
import { isOwnLine } from "@/lib/kioskOwnLines";
import { keepLine, keptAs, keptLine, keptLineName, lineIsKept, noteLineSound, tidyLines } from "@/lib/kioskLineStore";
import { KITCHEN_SPEECH, onSpeechRoutesChange, speechRoutes } from "@/lib/kioskSpeechRoutes";
import type { ShowRole } from "@/lib/kioskGameChant";

let context: AudioContext | null = null;

function audioContext(): AudioContext | null {
  if (context) return context;
  const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  context = new Ctor();
  return context;
}

/** The page's one audio context, for longer sounds built elsewhere (lib/kioskGameSounds.ts). Null when the browser has none. */
export function kioskAudioContext(): AudioContext | null {
  return audioContext();
}

let mixes: { ctx: AudioContext; into: AudioNode } | null = null;
/**
 * Where the game hype's voices and its cues both go: one limiter, so "Skol!"
 * on top of the drums, or a line over a horn's tail, can't distort.
 */
export function gameHypeMix(ctx: AudioContext): AudioNode {
  if (mixes?.ctx === ctx) return mixes.into;
  if (typeof ctx.createDynamicsCompressor !== "function") return ctx.destination;
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -4;
  limiter.knee.value = 0;
  limiter.ratio.value = 20;
  limiter.attack.value = 0.001;
  limiter.release.value = 0.12;
  limiter.connect(ctx.destination);
  mixes = { ctx, into: limiter };
  return limiter;
}

let voiceTap: { ctx: AudioContext; into: AnalyserNode; samples: Float32Array<ArrayBuffer> } | null = null;
/** The hype's voices on their way to the mix, through a meter, so the cartoon stage can move the mouth with the real sound (never the drums or the crowd). */
function hypeVoiceInto(ctx: AudioContext): AudioNode {
  if (voiceTap?.ctx === ctx) return voiceTap.into;
  if (typeof ctx.createAnalyser !== "function") return gameHypeMix(ctx);
  const meter = ctx.createAnalyser();
  meter.fftSize = 1024;
  meter.connect(gameHypeMix(ctx));
  voiceTap = { ctx, into: meter, samples: new Float32Array(meter.fftSize) };
  return meter;
}

/**
 * How loud the hype's voice is right now (0 to about 0.4, from the sound
 * itself), or null when there's nothing to measure: the tablet's or the
 * browser's own voice is saying the line, or the browser has no meter.
 */
export function hypeVoiceLevel(): number | null {
  if (!voiceTap || current?.onDevice) return null;
  voiceTap.into.getFloatTimeDomainData(voiceTap.samples);
  let sum = 0;
  for (const sample of voiceTap.samples) sum += sample * sample;
  return Math.sqrt(sum / voiceTap.samples.length);
}

/** True when the browser is still holding sound back until someone taps. */
export function kioskAudioLocked(): boolean {
  const ctx = audioContext();
  return !ctx || ctx.state !== "running";
}

let speechPrimed = false;
export function unlockKioskAudio(): void {
  const ctx = audioContext();
  if (ctx && ctx.state !== "running") void ctx.resume().catch(() => undefined);
  // Speaking once inside a tap lets later, untouched announcements through.
  if (!speechPrimed && "speechSynthesis" in window) {
    speechPrimed = true;
    const silent = new SpeechSynthesisUtterance(" ");
    silent.volume = 0;
    window.speechSynthesis.speak(silent);
  }
}

/**
 * Lets sound play if it can: call it inside a tap (the game hype's button),
 * so the browser counts the touch. Resolves true once sound plays, false if
 * it's still held back after `waitMs`.
 */
export async function kioskAudioReady(waitMs = 1_500): Promise<boolean> {
  unlockKioskAudio();
  const ctx = audioContext();
  if (!ctx) return false;
  if (ctx.state !== "running") {
    await Promise.race([ctx.resume().catch(() => undefined), new Promise(resolve => window.setTimeout(resolve, waitMs))]);
  }
  return !kioskAudioLocked();
}

const NOTES = {
  // A gentle rising three-note chime for reminders, a brighter pair for timers.
  reminder: [523.25, 659.25, 783.99],
  timer: [880, 1174.66],
  // Short and soft: "I heard my name, go ahead".
  wake: [659.25, 987.77],
  // Falling pair: "OK, done" after a "thanks".
  bye: [987.77, 659.25],
};

// When the screen itself is making sound (a chime, an alarm, speech), so the
// wake-word listener can ignore its own voice. Time in ms since the epoch.
let soundUntil = 0;
function soundFor(ms: number) {
  soundUntil = Math.max(soundUntil, Date.now() + ms);
}

/** Held while something longer than one line plays (the game hype: claps, lines, claps). */
let soundHolds = 0;

/**
 * The screen counts as making sound (kioskMakingSound) until the returned
 * release is called, gaps between lines included, so nothing else (a cheer,
 * the chant, a follow-up listen) starts in one. Not a chime: the wake
 * listener keeps hearing through it, so its name and "stop" still work.
 */
export function holdKioskSound(): () => void {
  soundHolds += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    soundHolds -= 1;
    soundFor(700);
  };
}

/** True while (or just after) the screen chimes, rings or talks. */
export function kioskMakingSound(): boolean {
  const speaking = current !== null || ("speechSynthesis" in window && window.speechSynthesis.speaking);
  return speaking || soundHolds > 0 || alarmTimer !== null || Date.now() < soundUntil;
}

/**
 * Like kioskMakingSound, but leaves out the screen's own speech: saying the
 * wake name over it stops it ("Hey Homie, stop"), the way a smart speaker
 * can be interrupted. Echo cancellation keeps the speech out of the mic.
 */
export function kioskRingingOrChiming(): boolean {
  return alarmTimer !== null || kioskChiming();
}

/**
 * Only a chime (not the timer alarm, not speech). While a timer rings the
 * wake listener keeps hearing through the alarm, so "stop" and the name work
 * (echo cancellation takes most of the alarm out of the microphone).
 */
export function kioskChiming(): boolean {
  return current === null && !("speechSynthesis" in window && window.speechSynthesis.speaking) && Date.now() < soundUntil;
}

/** What the screen is saying right now, if anything (so a line with the wake name in it can't wake it). */
export function kioskSpeakingText(): string | null {
  return current?.text ?? null;
}

export function playChime(kind: keyof typeof NOTES): Promise<void> {
  const ctx = audioContext();
  if (!ctx || ctx.state !== "running") return Promise.resolve();
  const start = ctx.currentTime + 0.02;
  const step = kind === "reminder" ? 0.28 : kind === "wake" ? 0.12 : 0.18;
  NOTES[kind].forEach((frequency, index) => {
    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();
    oscillator.type = "sine";
    oscillator.frequency.value = frequency;
    const at = start + index * step;
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(0.35, at + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.9);
    oscillator.connect(gain).connect(ctx.destination);
    oscillator.start(at);
    oscillator.stop(at + 1);
  });
  const lengthMs = (NOTES[kind].length * step + 0.9) * 1000;
  soundFor(lengthMs + 300);
  return new Promise(resolve => window.setTimeout(resolve, lengthMs));
}

/**
 * "Got it": one short, soft note the moment a turn's words are in and they're
 * a real request (KioskVoice), before any answer. About 150 ms and quieter
 * than the other chimes; a single note, so it never sounds like the wake
 * (rising pair) or the goodbye (falling pair). Counts as the screen's own
 * sound, so the wake listener ignores it.
 */
export function playHeardCue(): void {
  const ctx = audioContext();
  if (!ctx || ctx.state !== "running") return;
  const at = ctx.currentTime + 0.01;
  const oscillator = ctx.createOscillator();
  const gain = ctx.createGain();
  oscillator.type = "sine";
  oscillator.frequency.value = 1174.66;
  gain.gain.setValueAtTime(0.0001, at);
  gain.gain.exponentialRampToValueAtTime(0.12, at + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + HEARD_CUE_MS / 1000);
  oscillator.connect(gain).connect(ctx.destination);
  oscillator.start(at);
  oscillator.stop(at + HEARD_CUE_MS / 1000 + 0.02);
  heardCueEndsAt = at + HEARD_CUE_MS / 1000 + 0.03;
  // The note, plus the room's echo of it.
  soundFor(HEARD_CUE_MS + 300);
}
export const HEARD_CUE_MS = 150;

/**
 * Motion at a camera (components/kiosk/KioskPopups.tsx): one soft, low bell
 * note, about 0.8 s, far quieter than the reminder chime and lower and longer
 * than the "got it" note, so it reads as "have a look" rather than "someone's
 * at the door". The caller keeps it out of quiet hours (10 PM–6 AM); it counts
 * as the screen's own sound, so the wake listener ignores it. Silent while
 * sound is locked.
 */
export function playSoftNote(): void {
  const ctx = audioContext();
  if (!ctx || ctx.state !== "running") return;
  const at = ctx.currentTime + 0.02;
  // The note and a quiet octave above it, like a small bell.
  for (const [frequency, level] of [[587.33, 0.1], [1174.66, 0.025]] as const) {
    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();
    oscillator.type = "sine";
    oscillator.frequency.value = frequency;
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(level, at + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + SOFT_NOTE_MS / 1000);
    oscillator.connect(gain).connect(ctx.destination);
    oscillator.start(at);
    oscillator.stop(at + SOFT_NOTE_MS / 1000 + 0.02);
  }
  soundFor(SOFT_NOTE_MS + 300);
}
export const SOFT_NOTE_MS = 800;

/**
 * "Everyone's ready!" (components/kiosk/KioskReadyCelebration.tsx): a short,
 * bright fanfare, about 1.4 s. A rising major arpeggio and a held chord,
 * triangle waves at a moderate level, synthesized here (no files). The caller
 * keeps it out of quiet hours (10 PM–6 AM); it counts as the screen's own
 * sound, so the wake listener ignores it. Silent while sound is locked.
 */
export function playFanfare(): void {
  const ctx = audioContext();
  if (!ctx || ctx.state !== "running") return;
  const start = ctx.currentTime + 0.02;
  const notes: Array<{ f: number; at: number; len: number }> = [
    { f: 523.25, at: 0, len: 0.16 },    // C5
    { f: 659.25, at: 0.14, len: 0.16 }, // E5
    { f: 783.99, at: 0.28, len: 0.16 }, // G5
    // The held chord: C6 over E5 and G5.
    { f: 1046.5, at: 0.44, len: 0.9 },
    { f: 783.99, at: 0.44, len: 0.9 },
    { f: 659.25, at: 0.44, len: 0.9 },
  ];
  for (const note of notes) {
    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();
    oscillator.type = "triangle";
    oscillator.frequency.value = note.f;
    const at = start + note.at;
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(0.18, at + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + note.len);
    oscillator.connect(gain).connect(ctx.destination);
    oscillator.start(at);
    oscillator.stop(at + note.len + 0.02);
  }
  soundFor(1_400 + 300);
}
/** Audio-clock time the "got it" note has faded out; a reply starts no sooner. */
let heardCueEndsAt = 0;

/** The beats of the game-time chant's claps, in seconds: two slow, three quick ("clap, clap, clap-clap-clap"). */
export const CLAP_BEATS = [0, 0.42, 0.84, 1.05, 1.26];
const clapNodes = new Set<AudioBufferSourceNode>();
let clapNoise: AudioBuffer | null = null;

/**
 * The game-time chant's handclaps (components/kiosk/useKioskGameChant.ts),
 * synthesized here (no files): each clap is a few very quick bursts of
 * filtered noise, like several hands, and a short tail, on CLAP_BEATS (about
 * 1.5 s). The caller keeps it out of quiet hours (10 PM–6 AM); it counts as
 * the screen's own sound, so the wake listener ignores it. Silent while sound
 * is locked. Resolves when the last clap has faded.
 */
export function playClaps(): Promise<void> {
  const ctx = audioContext();
  if (!ctx || ctx.state !== "running") return Promise.resolve();
  if (!clapNoise || clapNoise.sampleRate !== ctx.sampleRate) {
    const length = Math.floor(ctx.sampleRate * 0.25);
    clapNoise = ctx.createBuffer(1, length, ctx.sampleRate);
    const data = clapNoise.getChannelData(0);
    for (let i = 0; i < length; i++) data[i] = Math.random() * 2 - 1;
  }
  clapInto(ctx, clapNoise, ctx.currentTime + 0.03, source => {
    source.addEventListener("ended", () => { clapNodes.delete(source); }, { once: true });
    clapNodes.add(source);
  });
  const lengthMs = CLAPS_LONG_S * 1000;
  soundFor(lengthMs + 300);
  return new Promise(resolve => window.setTimeout(resolve, lengthMs));
}

/** How long one round of claps takes, to the last one's fade. */
const CLAPS_LONG_S = CLAP_BEATS[CLAP_BEATS.length - 1] + 0.27;

/** One round of claps as sound to place (a saved show's replay, lib/showReplayPlayer.ts). */
export async function renderClaps(rate: number): Promise<AudioBuffer> {
  const ctx = new OfflineAudioContext(1, Math.ceil(CLAPS_LONG_S * rate), rate);
  const noise = ctx.createBuffer(1, Math.floor(rate * 0.25), rate);
  const data = noise.getChannelData(0);
  for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  clapInto(ctx, noise, 0, () => undefined);
  return ctx.startRendering();
}

function clapInto(ctx: BaseAudioContext, noise: AudioBuffer, start: number, made: (source: AudioBufferSourceNode) => void): void {
  const out = ctx.createGain();
  out.gain.value = 0.55;
  out.connect(ctx.destination);
  CLAP_BEATS.forEach((beat, index) => {
    const source = ctx.createBufferSource();
    source.buffer = noise;
    const low = ctx.createBiquadFilter();
    low.type = "highpass";
    low.frequency.value = 700;
    const band = ctx.createBiquadFilter();
    band.type = "bandpass";
    // A little different each time, so it sounds like hands, not a drum machine.
    band.frequency.value = 1150 + ((index * 137) % 300);
    band.Q.value = 0.8;
    const gain = ctx.createGain();
    const at = start + beat;
    gain.gain.setValueAtTime(0.0001, start);
    for (const [offset, level] of [[0, 1], [0.011, 0.75], [0.021, 0.85]] as const) {
      gain.gain.setValueAtTime(level, at + offset);
      gain.gain.exponentialRampToValueAtTime(0.06, at + offset + 0.009);
    }
    gain.gain.setValueAtTime(0.7, at + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + 0.03 + 0.16);
    source.connect(low).connect(band).connect(gain).connect(out);
    made(source);
    source.start(at);
    source.stop(at + 0.24);
  });
}

/** Stops any claps still to come (the chant's pop-up was closed). */
export function stopClaps(): void {
  for (const source of clapNodes) {
    try {
      source.stop();
    } catch {
      // Already stopped.
    }
  }
  clapNodes.clear();
}

// The timer alarm: a repeating sound (Settings → Wall screen → Timer alarm;
// the default is loud beeps, like an alarm clock) until stopAlarm(), and
// never longer than `maxMs`. While sound is still locked it keeps trying, so
// the first tap on the screen lets it be heard.

/** One note of an alarm pattern: when it starts (s), how long it sounds (s), and its pitch (Hz, `to` for a slide). */
interface AlarmNote { at: number; length: number; frequency: number; to?: number }
interface AlarmPattern { everyMs: number; wave: OscillatorType; peak: number; bell?: boolean; notes: AlarmNote[] }

const ALARM_PATTERNS: Record<TimerAlarmSound, AlarmPattern> = {
  // What the alarm always was: four sharp beeps every 1.4 s.
  beep: { everyMs: 1_400, wave: "square", peak: 0.9, notes: [2093, 1760, 2093, 1760].map((frequency, index) => ({ at: index * 0.2, length: 0.14, frequency })) },
  // Bell sounds: note plus its 0.25 overtone stays under the old beep's 0.9 peak (each strike fades fast, so overlaps add little).
  // A bright rising triad, every 2 s.
  chime: { everyMs: 2_000, wave: "sine", peak: 0.72, bell: true, notes: [1046.5, 1318.51, 1567.98].map((frequency, index) => ({ at: index * 0.22, length: 1.1, frequency })) },
  // Two soft bell strikes with long tails, every 3 s.
  bells: { everyMs: 3_000, wave: "sine", peak: 0.68, bell: true, notes: [{ at: 0, length: 2.2, frequency: 1318.51 }, { at: 0.6, length: 2.2, frequency: 1046.5 }] },
  // A tone sliding up an octave and a half, twice.
  rising: { everyMs: 2_000, wave: "triangle", peak: 0.85, notes: [0, 0.8].map(at => ({ at, length: 0.65, frequency: 523.25, to: 1567.98 })) },
};

const ALARM_VOLUME: Record<TimerAlarmVolume, number> = { quiet: 0.15, normal: 0.4, loud: 1 };

let alarmTimer: number | null = null;
let alarmStopAt = 0;
let alarmOut: AudioNode | null = null;
const alarmNodes = new Set<OscillatorNode>();

function alarmOutput(ctx: AudioContext): AudioNode {
  if (alarmOut) return alarmOut;
  // A compressor lets the beeps run hot without clipping into a crackle.
  const compressor = ctx.createDynamicsCompressor();
  compressor.threshold.value = -6;
  compressor.ratio.value = 4;
  compressor.connect(ctx.destination);
  alarmOut = compressor;
  return compressor;
}

function alarmBurst(ctx: AudioContext, pattern: AlarmPattern, volume: number): void {
  const out = alarmOutput(ctx);
  const start = ctx.currentTime + 0.02;
  const peak = Math.max(0.0002, pattern.peak * volume);
  const play = (note: AlarmNote, frequency: number, level: number) => {
    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();
    oscillator.type = pattern.wave;
    const at = start + note.at;
    const end = at + note.length;
    oscillator.frequency.setValueAtTime(frequency, at);
    if (note.to) oscillator.frequency.exponentialRampToValueAtTime(note.to * (frequency / note.frequency), end);
    gain.gain.setValueAtTime(0.0001, at);
    gain.gain.exponentialRampToValueAtTime(level, at + 0.01);
    if (pattern.bell) {
      // Struck: straight up, then a long fade.
      gain.gain.exponentialRampToValueAtTime(0.0001, end);
    } else {
      gain.gain.setValueAtTime(level, end - 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, end);
    }
    oscillator.connect(gain).connect(out);
    alarmNodes.add(oscillator);
    oscillator.onended = () => alarmNodes.delete(oscillator);
    oscillator.start(at);
    oscillator.stop(end + 0.01);
  };
  for (const note of pattern.notes) {
    play(note, note.frequency, peak);
    // A quiet partial above the note makes it ring like a bell.
    if (pattern.bell) play({ ...note, length: note.length * 0.6 }, note.frequency * 2.76, Math.max(0.0001, peak * 0.25));
  }
}

export interface AlarmSound { sound: TimerAlarmSound; volume: TimerAlarmVolume }

export function startAlarm(maxMs = 5 * 60_000, choice: AlarmSound = TIMER_ALARM_DEFAULTS): void {
  alarmStopAt = Date.now() + maxMs;
  if (alarmTimer !== null) return;
  const pattern = ALARM_PATTERNS[choice.sound] ?? ALARM_PATTERNS.beep;
  const volume = ALARM_VOLUME[choice.volume] ?? ALARM_VOLUME.loud;
  const ring = () => {
    if (Date.now() > alarmStopAt) { stopAlarm(); return; }
    const ctx = audioContext();
    if (ctx && ctx.state === "running") alarmBurst(ctx, pattern, volume);
  };
  ring();
  alarmTimer = window.setInterval(ring, pattern.everyMs);
}

export function stopAlarm(): void {
  if (alarmTimer !== null) window.clearInterval(alarmTimer);
  alarmTimer = null;
  for (const node of alarmNodes) {
    try { node.stop(); } catch { /* already stopped */ }
  }
  alarmNodes.clear();
}

/**
 * Settings' Preview: a few seconds of the chosen alarm in this browser, after
 * "Your timer is done." in the browser's own voice if that's on (nothing goes
 * to the server). Call it from a click. Resolves when it has finished or was
 * stopped with stopAlarm().
 */
let previewRun = 0;
export async function previewTimerAlarm(choice: AlarmSound & { sayDone: boolean }, ringMs = 6_000): Promise<void> {
  stopTimerAlarmPreview();
  const run = previewRun;
  const ctx = audioContext();
  if (ctx && ctx.state !== "running") await ctx.resume().catch(() => undefined);
  // A fixed line of ours, so it needs no check.
  if (choice.sayDone) await queueOnDevice("Your timer is done.", "alarm-preview", true);
  if (run !== previewRun) return;
  startAlarm(ringMs, choice);
  const timer = alarmTimer;
  await new Promise<void>(resolve => {
    const check = window.setInterval(() => {
      if (alarmTimer !== timer || Date.now() > alarmStopAt) {
        window.clearInterval(check);
        if (alarmTimer === timer) stopAlarm();
        resolve();
      }
    }, 200);
  });
}

/** Stops a Preview, whether it's still talking or already ringing. */
export function stopTimerAlarmPreview(): void {
  previewRun++;
  stopSpeaking("alarm-preview");
  stopAlarm();
}

// Speech goes through the server first, in the voice picked in Settings →
// Voice (/api/kiosk/voice/speak-stream). If that fails (offline, the day's
// cap, the service down) the device's own voice says it instead: the wall
// screen app's (lib/deviceSpeech.ts; Android's WebView has no
// speechSynthesis), else the browser's. With "Tablet's own voice" chosen,
// the app's voice says every line and the server makes no audio.
//
// A voice the server didn't make never says anything the server hasn't
// cleared: its own fixed wording (isOwnLine), or a line moderation passed
// (/api/kiosk/voice/speak-check, which knows the lines it wrote and checked
// itself). A line moderation refuses, or can't check, isn't said at all.
// Lines are queued, so a reminder and a voice reply never talk over each other.
// The gym screen asks its own routes instead (lib/kioskSpeechRoutes.ts: its
// voice, and congratulations only), and nothing is said there unasked.

// Longer than the server's own limits (moderation, then up to 10 s of speech), so it never pays for audio nobody waits for.
const SERVER_SPEECH_TIMEOUT_MS = 15_000;
let speechQueue: Promise<void> = Promise.resolve();
/** Parts played from the screen's own copy since the page loaded (sent with /command's timings). */
let keptPlays = 0;
export function kioskKeptSpeechPlays(): number {
  return keptPlays;
}

/** One queued line. `owner` lets the voice sheet drop its own reply without touching a reminder. */
type Line = {
  /** Filled in with what the server calls each part. */
  names?: Array<string | null>;
  text: string; parts: string[]; owner: string | null; cancelled: boolean; deviceOnly?: boolean; onFirstSound?: (at: number) => void;
  /** Asked for when the line was queued (speak's `prefetch`), so it's ready the moment the line before it ends. */
  streams?: StreamedPart[];
  /** Those asks, so dropping the line before its turn stops paying for them too. */
  fetches?: AbortController[];
  /** A part of the game hype (speak's `purpose`): the server also counts it against the hype's own cap. */
  hype?: boolean;
  /** A line of the family news, handled like a hype line; the server counts it against the news's own cap instead. */
  news?: boolean;
  /**
   * A line of a supplied pregame show (speak's `role`): the host's, the co-host's or the rookie's (or theirs on the gym
   * screen, whose server route tells whose it is from the line). The server gives each its own voice, so its sound is never kept or looked up here (the kept lines are the household's voice only).
   */
  role?: ShowRole;
  /** One of the shows' fixed lines (speak's `keep`): the tablet may have its sound from another day, and may keep it. */
  keep?: boolean;
  /** Whether the server cleared it for a voice it didn't make (clearedForDevice), asked at most once. */
  cleared?: Promise<boolean>;
  /** A device-only line: the screen's own fixed words (the alarm preview), said without asking the server. */
  fixed?: boolean;
  /** A device-only line's pieces, each asked to be cleared when it was queued. */
  pieceChecks?: Promise<boolean>[];
  /** Being said by the wall screen app's voice (so stopping it tells the app). */
  onTablet?: boolean;
  /** Being said by the device's own voice, the app's or the browser's (nothing for hypeVoiceLevel to measure). */
  onDevice?: boolean;
};

/** Tells whoever asked when the line's first sound plays (performance.now() time), once. */
function firstSound(line: Line, at: number) {
  const tell = line.onFirstSound;
  line.onFirstSound = undefined;
  tell?.(at);
}
const pending = new Set<Line>();
let current: Line | null = null;
/** Everything scheduled to play for the current line (a streamed part is many small pieces). */
const currentSources = new Set<AudioBufferSourceNode>();
const currentFetches = new Set<AbortController>();

/**
 * A line split so speaking can start sooner: the first sentence, then the
 * rest. Must match speechParts in the server's lib/voiceSpeech.ts (the server
 * starts making exactly these parts as soon as it writes a reply).
 */
/** The server's clipForSpeech (lib/voiceSpeech.ts): what one request may speak, cut at a word. */
const SPEECH_MAX_CHARS = 450;
function clipForSpeech(text: string): string {
  // Zero-width and other invisible format characters go first, so they can't hide a word from moderation.
  const flat = text.replace(/\p{Cf}/gu, "").replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim();
  if (flat.length <= SPEECH_MAX_CHARS) return flat;
  const cut = flat.slice(0, SPEECH_MAX_CHARS);
  const space = cut.lastIndexOf(" ");
  return `${space > SPEECH_MAX_CHARS * 0.7 ? cut.slice(0, space) : cut}…`;
}

export function speechParts(text: string): string[] {
  const line = clipForSpeech(text);
  const end = /[.!?](?=\s)/g;
  let match: RegExpExecArray | null;
  while ((match = end.exec(line))) {
    const at = match.index + 1;
    if (at < 15) continue;
    if (at > 200) break;
    // A long first sentence: start with its first clause instead, so there's less to make before the first word.
    const comma = at > 80 ? line.slice(20, 80).indexOf(", ") : -1;
    const cut = comma >= 0 ? 20 + comma + 1 : at;
    const first = line.slice(0, cut).trim();
    const rest = line.slice(cut).trim();
    return rest.length >= 15 ? [first, rest] : [line];
  }
  return [line];
}

/** Homie on the tablet: a touch quicker than Android's usual pace, like the OpenAI voice's 1.1. */
const TABLET_RATE = 1.1;
/** Reading a recipe step: unhurried. */
const READING_RATE = 0.95;

/**
 * Whether a voice the server didn't make may say this line: the server's own
 * fixed wording at once, else the server's answer (it knows the lines it
 * wrote and checked; anything else is moderated). No answer means no.
 */
function clearedForDevice(line: Line): Promise<boolean> {
  if (!line.cleared) line.cleared = clearedText(clipForSpeech(line.text));
  return line.cleared;
}

// Exact lines the server cleared, kept an hour so saying one again (a reminder,
// a recipe step read twice) needs no second check. Only passes are kept.
const CLEARED_KEEP_MS = 60 * 60_000;
const CLEARED_MAX = 200;
const clearedLines = new Map<string, number>();
const clearing = new Map<string, Promise<boolean>>();

// The gym screen and the kitchen's are told yes by different servers' rules (lib/kioskSpeechRoutes.ts),
// and may speak in different voices: what one cleared or kept is never used by the other.
onSpeechRoutesChange(() => {
  clearedLines.clear();
  clearing.clear();
  resetSpeechMemory();
});

/** Whether a voice the server didn't make may say exactly this text (already clipped). */
function clearedText(text: string): Promise<boolean> {
  if (speechRoutes().ownLinesFree && isOwnLine(text)) return Promise.resolve(true);
  const at = clearedLines.get(text);
  if (at !== undefined && Date.now() - at < CLEARED_KEEP_MS) return Promise.resolve(true);
  const asking = clearing.get(text);
  if (asking) return asking;
  const routes = speechRoutes();
  const asked = askServerToClear(text).then(ok => {
    // Asked of the routes before a switch: that answer isn't the new routes' to keep.
    if (routes !== speechRoutes()) return ok;
    clearing.delete(text);
    if (ok) {
      clearedLines.delete(text);
      clearedLines.set(text, Date.now());
      for (const oldest of clearedLines.keys()) {
        if (clearedLines.size <= CLEARED_MAX) break;
        clearedLines.delete(oldest);
      }
    }
    return ok;
  });
  clearing.set(text, asked);
  return asked;
}

/**
 * Words read aloud as written (a recipe step), in pieces the server checks
 * whole: each at most SPEECH_MAX_CHARS, cut after a sentence, else at a space.
 */
function readingPieces(text: string): string[] {
  const pieces: string[] = [];
  let rest = text.trim();
  while (rest.length > SPEECH_MAX_CHARS) {
    const head = rest.slice(0, SPEECH_MAX_CHARS);
    const sentence = Math.max(head.lastIndexOf(". "), head.lastIndexOf("! "), head.lastIndexOf("? "));
    const space = head.lastIndexOf(" ");
    const cut = sentence > SPEECH_MAX_CHARS / 3 ? sentence + 1 : space > 0 ? space : SPEECH_MAX_CHARS;
    pieces.push(rest.slice(0, cut));
    rest = rest.slice(cut).trim();
  }
  pieces.push(rest);
  return pieces.map(clipForSpeech).filter(Boolean);
}

async function askServerToClear(text: string): Promise<boolean> {
  try {
    const response = await fetch(speechRoutes().check, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
      cache: "no-store",
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) return false;
    return (await response.json() as { ok?: unknown }).ok === true;
  } catch {
    return false;
  }
}

/** Says it in the device's own voice: the wall screen app's, else the browser's. */
async function sayOnDevice(line: Line, text: string, rate: number): Promise<"said" | "stopped" | "failed"> {
  if (line.cancelled) return "stopped";
  line.onDevice = true;
  try {
    return await sayItOnDevice(line, text, rate);
  } finally {
    line.onDevice = false;
  }
}

async function sayItOnDevice(line: Line, text: string, rate: number): Promise<"said" | "stopped" | "failed"> {
  if (tabletVoiceReady()) {
    line.onTablet = true;
    const outcome = await sayOnTablet(text, rate, () => firstSound(line, performance.now()));
    line.onTablet = false;
    if (outcome !== "failed") return outcome === "done" ? "said" : "stopped";
  }
  if (!("speechSynthesis" in window)) return "failed";
  await speakWithDevice(line, text);
  return line.cancelled ? "stopped" : "said";
}

function speakWithDevice(line: Line, text = line.text): Promise<void> {
  if (!("speechSynthesis" in window) || line.cancelled) return Promise.resolve();
  return new Promise(resolve => {
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.onstart = () => firstSound(line, performance.now());
    utterance.rate = READING_RATE;
    utterance.lang = navigator.language || "en-US";
    // Some browsers never fire onend; don't hold the queue forever.
    const fallback = window.setTimeout(resolve, 2_000 + text.length * 90);
    utterance.onend = utterance.onerror = () => {
      window.clearTimeout(fallback);
      resolve();
    };
    window.speechSynthesis.speak(utterance);
  });
}

// The server streams each part as raw 24 kHz 16-bit mono PCM while it's
// made (/api/kiosk/voice/speak-stream), so the first words play about a
// second sooner than waiting for the whole clip.
const STREAM_RATE = 24_000;
// A little cushion before the first piece, and after a gap, so small delays between pieces don't click.
const STREAM_LEAD_S = 0.12;

// The game hype's lines follow each other like two people talking: the
// silence a recording has before its first word and after its last isn't
// waited for, and the next line's first word comes HANDOFF_S after the last
// one's, on the audio clock, when its sound is already here.
/** The quiet between one hype line's last word and the next one's first. */
export const HANDOFF_S = 0.15;
/** Below this (about -40 dBFS) a recording counts as quiet. */
const QUIET_LEVEL = 0.01;
/** Kept before the first sound, so a soft first letter isn't clipped. */
const SOFT_START_S = 0.05;
/** The line hands over this long before its last word is over, so the next can be placed on the audio clock. */
const HANDOVER_EARLY_S = 0.05;
/** With this much of a line here it can start without the cushion. */
const READY_S = 0.4;
/** When the last hype line's last word ends (audio clock), and whose line it was. */
let lastWordEndsAt = 0;
let lastOwner: string | null = null;

/** The first and last samples that are more than quiet, or null. */
function loudSpan(samples: Float32Array): { first: number; last: number } | null {
  let first = 0;
  while (first < samples.length && Math.abs(samples[first]) <= QUIET_LEVEL) first++;
  if (first === samples.length) return null;
  let last = samples.length - 1;
  while (Math.abs(samples[last]) <= QUIET_LEVEL) last--;
  return { first, last };
}

/** One part being fetched: its PCM pieces so far, and whether more may come. */
interface StreamedPart {
  pieces: Float32Array<ArrayBuffer>[];
  finished: boolean;
  /** False when the server said no before any audio (the device's voice may then say that part). */
  ok: boolean;
  /** The server refused this part (422: moderation said no, or couldn't check): no voice says it. */
  refused?: boolean;
  wake: () => void;
}

function streamPart(text: string, line?: Line, index = 0): StreamedPart {
  // Said before in this voice (lib/kioskSpeechMemory.ts): play it at once.
  const announcer = line?.role !== undefined;
  const kept = announcer ? null : rememberedSpeech(text);
  if (kept) {
    keptPlays++;
    return { pieces: [...kept], finished: true, ok: true, wake: () => undefined };
  }
  // A fixed line of a show, on the kitchen's screen only: its sound may be on the tablet from another day.
  const keep = line?.keep === true && speechRoutes() === KITCHEN_SPEECH;
  const part: StreamedPart = { pieces: [], finished: false, ok: true, wake: () => undefined };
  const controller = new AbortController();
  currentFetches.add(controller);
  line?.fetches?.push(controller);
  const timer = window.setTimeout(() => controller.abort(), SERVER_SPEECH_TIMEOUT_MS);
  const done = (ok: boolean) => {
    part.ok = part.ok && (ok || part.pieces.length > 0);
    part.finished = true;
    window.clearTimeout(timer);
    currentFetches.delete(controller);
    part.wake();
  };
  const routes = speechRoutes();
  void (async () => {
    try {
      const stored = keep ? await keptLine(text, line.role) : null;
      if (stored && routes === speechRoutes()) {
        part.pieces.push(stored);
        if (line?.names) line.names[index] = keptLineName(text, line.role);
        return done(true);
      }
      const response = await fetch(routes.stream, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(line?.hype ? { text, [line.news ? "news" : "hype"]: true, role: line.role } : { text }),
        cache: "no-store",
        signal: controller.signal,
      });
      if (!response.ok || !response.body) {
        part.refused = response.status === 422;
        return done(false);
      }
      const voice = response.headers.get("X-Speech-Voice");
      if (!announcer) noteSpeechVoice(voice);
      if (line?.names) line.names[index] = response.headers.get("X-Show-Line");
      if (keep) noteLineSound(line.role, voice);
      // Only a line the server sent whole (made and checked before) is kept: a
      // stream can stop early, and a cut-off line must never be replayed.
      const whole = response.headers.get("X-Speech-Whole") === "1";
      const reader = response.body.getReader();
      let carry: number | null = null; // an odd byte left over from the last piece
      for (;;) {
        const { value, done: ended } = await reader.read();
        if (ended) break;
        if (!value || value.length === 0) continue;
        let bytes = value;
        if (carry !== null) {
          const joined = new Uint8Array(value.length + 1);
          joined[0] = carry;
          joined.set(value, 1);
          bytes = joined;
          carry = null;
        }
        if (bytes.length % 2 === 1) {
          carry = bytes[bytes.length - 1];
          bytes = bytes.subarray(0, bytes.length - 1);
        }
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const samples = new Float32Array(bytes.length / 2);
        for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true) / 32768;
        part.pieces.push(samples);
        part.wake();
      }
      if (whole && !announcer && routes === speechRoutes()) rememberSpeech(text, voice, part.pieces.slice());
      // Put away after the show (keepShowLines), never while it plays.
      const under = keep && routes === speechRoutes() ? keptAs(voice) : null;
      if (voice && under) linesToKeep.set(`${under}\n${text}`, { text, voice, under, role: line!.role, news: line!.news === true });
      done(true);
    } catch {
      done(false);
    }
  })();
  return part;
}

/** Fixed lines said since the last keepShowLines, to be asked for once more. */
const linesToKeep = new Map<string, { text: string; voice: string; under: string; role: ShowRole | undefined; news: boolean }>();
onSpeechRoutesChange(() => linesToKeep.clear());

/**
 * Once a show is over: keeps the sound of its fixed lines on the tablet
 * (lib/kioskLineStore.ts). A line that was made while it played came in as a
 * stream, which can't be told from one cut short, so each is asked for again
 * from the server's own finished copy (`cached`: that copy or nothing, never
 * made or paid for), which also tells the server the tablet has it now. One at a time, in the background, given up as soon as
 * `stillQuiet` says no; every failure just means asking again another day.
 */
export async function keepShowLines(stillQuiet: () => boolean): Promise<void> {
  const list = [...linesToKeep.values()];
  linesToKeep.clear();
  for (const line of list) {
    if (!stillQuiet() || speechRoutes() !== KITCHEN_SPEECH) return;
    if (await lineIsKept(line.text, line.under)) continue;
    const copy = await finishedCopy(line);
    if (copy) await keepLine(line.text, line.under, [copy.samples], Date.now(), copy.name);
  }
  if (stillQuiet()) await tidyLines();
}

async function finishedCopy(line: { text: string; voice: string; role: ShowRole | undefined; news: boolean }): Promise<{ samples: Float32Array; name: string | null } | null> {
  try {
    const response = await fetch(KITCHEN_SPEECH.stream, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: line.text, [line.news ? "news" : "hype"]: true, role: line.role, cached: true }),
      cache: "no-store",
      signal: AbortSignal.timeout(SERVER_SPEECH_TIMEOUT_MS),
    });
    // Whole, and in the voice it was heard in; anything else (204: the server has no copy) isn't kept.
    if (response.status !== 200 || response.headers.get("X-Speech-Whole") !== "1" || response.headers.get("X-Speech-Voice") !== line.voice) return null;
    const bytes = await response.arrayBuffer();
    if (bytes.byteLength === 0 || bytes.byteLength % 2 === 1) return null;
    const view = new DataView(bytes);
    const samples = new Float32Array(bytes.byteLength / 2);
    for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true) / 32768;
    return { samples, name: response.headers.get("X-Show-Line") };
  } catch {
    return null;
  }
}

/** Plays a streamed part piece by piece as it arrives; resolves when the last piece has played. */
async function playStreamed(line: Line, part: StreamedPart, ctx: AudioContext): Promise<"played" | "failed"> {
  let next = 0;
  let at = 0;
  let last: AudioBufferSourceNode | null = null;
  let wordsEndAt = 0;
  for (;;) {
    if (line.cancelled) return "played";
    if (next < part.pieces.length) {
      let samples = part.pieces[next++];
      const span = line.hype ? loudSpan(samples) : null;
      let softStart = 0;
      if (line.hype && !last) {
        // Nothing but quiet yet: not waited for.
        if (!span) continue;
        const from = Math.max(0, span.first - Math.round(SOFT_START_S * STREAM_RATE));
        softStart = (span.first - from) / STREAM_RATE;
        samples = samples.subarray(from);
      }
      const buffer = ctx.createBuffer(1, samples.length, STREAM_RATE);
      buffer.copyToChannel(samples, 0);
      const source = ctx.createBufferSource();
      source.buffer = buffer;
      source.connect(line.hype || line.role ? hypeVoiceInto(ctx) : ctx.destination);
      // Late (or first): start a moment from now; otherwise right after the piece before.
      if (at < ctx.currentTime + 0.02) at = ctx.currentTime + STREAM_LEAD_S;
      if (line.hype && !last) {
        const here = samples.length + part.pieces.slice(next).reduce((sum, piece) => sum + piece.length, 0);
        const soonest = ctx.currentTime + (part.finished || here >= READY_S * STREAM_RATE ? 0.02 : STREAM_LEAD_S);
        at = Math.max(soonest, lastWordEndsAt + HANDOFF_S - softStart);
      }
      // Never over the "got it" note: a reply from memory can be ready within its 150 ms.
      if (at < heardCueEndsAt) at = heardCueEndsAt;
      source.start(at);
      firstSound(line, performance.now() + Math.max(0, at - ctx.currentTime) * 1000);
      if (span) wordsEndAt = at + (last ? (span.last + 1) / STREAM_RATE : softStart + (span.last - span.first + 1) / STREAM_RATE);
      at += buffer.duration;
      currentSources.add(source);
      source.onended = () => currentSources.delete(source);
      last = source;
      continue;
    }
    if (part.finished) break;
    await new Promise<void>(resolve => { part.wake = resolve; });
  }
  if (!last) return part.ok ? "played" : "failed";
  const final = last;
  let timer: number | null = null;
  await new Promise<void>(resolve => {
    if (!currentSources.has(final)) return resolve();
    // Stopping it ends it too.
    final.addEventListener("ended", () => resolve(), { once: true });
    if (line.hype) timer = window.setTimeout(resolve, Math.max(0, (wordsEndAt - ctx.currentTime - HANDOVER_EARLY_S) * 1000));
  });
  if (timer !== null) window.clearTimeout(timer);
  if (line.hype && !line.cancelled) {
    lastWordEndsAt = wordsEndAt;
    lastOwner = line.owner;
  }
  return "played";
}

async function speakNow(line: Line): Promise<void> {
  pending.delete(line);
  if (line.cancelled) return;
  current = line;
  try {
    // Recipe steps, read as written but only once the server cleared each piece (they're the
    // household's or an AI's words); the alarm preview's fixed line needs no check.
    if (line.deviceOnly) {
      if (!deviceVoiceAvailable()) return;
      for (let i = 0; i < line.parts.length; i++) {
        if (line.cancelled) return;
        if (!line.fixed && !(await (line.pieceChecks?.[i] ?? clearedText(line.parts[i])))) return;
        if ((await sayOnDevice(line, line.parts[i], READING_RATE)) !== "said") return;
      }
      return;
    }
    if (!line.streams && tabletVoiceInUse() && !line.role) {
      // "Tablet's own voice": the whole line at once, once the server has cleared it. A
      // line it refused isn't said; only a tablet that couldn't speak falls back to the OpenAI voice.
      if (!(await clearedForDevice(line))) return;
      if ((await sayOnDevice(line, clipForSpeech(line.text), TABLET_RATE)) !== "failed") return;
    }
    const ctx = audioContext();
    // Sound still locked until a tap: only the (already primed) device voice can get through.
    if (!ctx || ctx.state !== "running") {
      if (deviceVoiceAvailable() && (await clearedForDevice(line))) await sayOnDevice(line, clipForSpeech(line.text), TABLET_RATE);
      return;
    }
    // Ask for every part at once (the server makes them side by side); play
    // each as it streams in, once the ones before it have been said.
    const streams = line.streams ?? line.parts.map((part, i) => streamPart(part, line, i));
    for (let i = 0; i < line.parts.length; i++) {
      if (line.cancelled) return;
      const outcome = await playStreamed(line, streams[i], ctx);
      // That part failed before any audio: the device's own voice says it, unless the server
      // refused that part, and only once the server cleared that part itself (a harmless
      // opening mustn't carry a part that wouldn't pass on its own).
      if (outcome === "failed" && !streams[i].refused && !line.cancelled && deviceVoiceAvailable() && (await clearedText(line.parts[i]))) {
        await sayOnDevice(line, line.parts[i], TABLET_RATE);
      }
    }
  } finally {
    if (current === line) current = null;
    // The room still echoes for a moment after the last word.
    soundFor(700);
  }
}

/**
 * Says it after anything already being said. Resolves when it has been said
 * (or skipped). `owner` names who asked, so stopSpeaking(owner) can drop it.
 * `after`: it waits for that too (the game-time chant's claps), while its
 * audio is already being asked for (use with `prefetch`). `before`: run when
 * its turn comes, just before it's said (the pregame show's drums); false
 * means don't say it after all. `role`: a line of a supplied pregame show,
 * asked for whole; it's the server's voice for that role even with "Tablet's
 * own voice" chosen (the tablet has only one), and the tablet says it only if
 * the server couldn't. `keep`: one of the shows' fixed lines
 * (lib/kioskShowFixedLines.ts), whose sound may be kept on the tablet.
 * `names`: filled in with the server's name for each part (lib/kioskShowRecord.ts).
 */
export function speak(
  text: string,
  owner: string | null = null,
  onFirstSound?: (at: number) => void,
  options: { prefetch?: boolean; after?: Promise<unknown>; before?: () => Promise<boolean>; purpose?: "hype" | "news"; role?: ShowRole; keep?: boolean; names?: Array<string | null> } = {},
): Promise<void> {
  const trimmed = text.trim();
  if (!trimmed) return Promise.resolve();
  const line: Line = {
    text: trimmed, parts: options.role ? [clipForSpeech(trimmed)] : speechParts(trimmed), owner, cancelled: false, onFirstSound,
    ...(options.role ? { role: options.role } : {}), ...(options.purpose ? { hype: true } : {}), ...(options.purpose === "news" ? { news: true } : {}),
    ...(options.keep && options.purpose ? { keep: true } : {}), ...(options.names ? { names: options.names } : {}),
  };
  if (tabletVoiceInUse() && !line.role) {
    // Cleared while the line before it is said, so the tablet starts the moment it's its turn.
    void clearedForDevice(line);
  } else if (options.prefetch && audioContext()?.state === "running") {
    // The rest of an answer whose first sentence is being said: fetch it now, so it follows on without a gap.
    line.fetches = [];
    line.streams = line.parts.map((part, i) => streamPart(part, line, i));
  }
  pending.add(line);
  const after = options.after;
  const before = options.before;
  const next = speechQueue.then(() => after?.catch(() => undefined)).then(async () => {
    if (before && !line.cancelled && !(await before().catch(() => false))) {
      line.cancelled = true;
      for (const controller of line.fetches ?? []) controller.abort();
    }
    await speakNow(line);
  }).catch(() => undefined);
  speechQueue = next;
  return next;
}

/**
 * Says it in the device's own voice only (no audio from the server): the wall
 * screen app's, else the browser's. In the same queue as everything else, so
 * the microphone knows the screen is talking. Used for reading recipe steps
 * aloud: the household's or an AI's words, so each piece is said only once
 * the server cleared it, like every other line.
 */
export function speakOnDevice(text: string, owner: string | null = null): Promise<void> {
  return queueOnDevice(text, owner, false);
}

function queueOnDevice(text: string, owner: string | null, fixed: boolean): Promise<void> {
  const trimmed = text.trim();
  if (!trimmed) return Promise.resolve();
  const parts = fixed ? [trimmed] : readingPieces(trimmed);
  const line: Line = { text: trimmed, parts, owner, cancelled: false, deviceOnly: true, fixed };
  // Asked now, so the check runs while anything before it is said; no voice, nothing to ask.
  if (!fixed && deviceVoiceAvailable()) line.pieceChecks = parts.map(clearedText);
  pending.add(line);
  const next = speechQueue.then(() => speakNow(line)).catch(() => undefined);
  speechQueue = next;
  return next;
}

/** Times everything was stopped at once (stopSpeaking() with no owner: Talk starting). */
let stoppedAll = 0;

/** So a run of lines (the game hype) can tell that everything was stopped while it waited between lines. */
export function kioskSpeechStoppedAll(): number {
  return stoppedAll;
}

const stopAllListeners = new Set<() => void>();
/** Told the moment everything is stopped, so sound that isn't speech (the game hype's drums and crowd) stops with it. */
export function onKioskSpeechStoppedAll(listener: () => void): () => void {
  stopAllListeners.add(listener);
  return () => { stopAllListeners.delete(listener); };
}

/**
 * Stops speech. With an owner, only that owner's lines (said now or waiting);
 * without one, everything, e.g. when someone taps Talk.
 */
export function stopSpeaking(owner?: string): void {
  if (owner === undefined) stoppedAll++;
  const matches = (line: Line) => owner === undefined || line.owner === owner;
  for (const line of pending) {
    if (!matches(line)) continue;
    line.cancelled = true;
    // Asked for ahead (prefetch) and now never said: stop paying for it.
    for (const controller of line.fetches ?? []) controller.abort();
  }
  if (owner === undefined) for (const listener of [...stopAllListeners]) listener();
  if (!current && (owner === undefined || owner === lastOwner)) {
    // The very end of a hype line that already handed over.
    for (const source of currentSources) { try { source.stop(); } catch { /* already stopped */ } }
    currentSources.clear();
  }
  if (!current || !matches(current)) return;
  current.cancelled = true;
  for (const controller of currentFetches) controller.abort();
  for (const source of currentSources) {
    try {
      source.stop();
    } catch {
      // Already stopped.
    }
  }
  currentSources.clear();
  if (current.onTablet) stopTablet();
  if ("speechSynthesis" in window) window.speechSynthesis.cancel();
}

/**
 * What /command should do ahead with its reply (`speakAhead`): true makes the
 * OpenAI voice's audio now; "check" (the tablet's own voice, or a device voice
 * while sound is locked) only starts the server's check of a line it didn't
 * write; false does nothing.
 */
export function kioskSpeakAhead(): true | "check" | false {
  if (tabletVoiceInUse()) return "check";
  if (!kioskAudioLocked()) return true;
  return deviceVoiceAvailable() ? "check" : false;
}

/** Chime, then say it. */
export async function announce(text: string, kind: keyof typeof NOTES = "reminder"): Promise<void> {
  await playChime(kind);
  await speak(text);
}
