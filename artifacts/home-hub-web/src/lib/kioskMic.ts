import { musicLikelyPlaying } from "./kioskMusicState";
import { opusSupported, startOpusClip, type OpusClip } from "./kioskOpus";
// The wall screen's one open microphone, shared. When the wake name is on,
// its listener (KioskWake) keeps the microphone open and hands every chunk of
// sound here. Talk records from the same sound instead of opening the
// microphone again, which on Android takes long enough to lose the first
// words after "Hey Homie". Nothing here leaves the tablet until Talk sends a
// finished clip, exactly as before.

/** Recent sound kept for a recording that starts with a wake (its first words came before the wake was spotted). */
const RING_MS = 2_000;
/** WAV fallback for Talk: 16 kHz, 16-bit mono (10 s ≈ 320 KB). Opus is sent when the browser can (about 30 KB). */
const OUT_RATE = 16_000;

interface Chunk { samples: Float32Array; rate: number; at: number }

let ring: Chunk[] = [];
let lastChunkAt = 0;
const listeners = new Set<(chunk: Chunk) => void>();

/** From the wake listener: one chunk of microphone sound (copied; the caller may hand its buffer on). */
export function pushMicChunk(samples: Float32Array, rate: number): void {
  const chunk = { samples: samples.slice(), rate, at: performance.now() };
  lastChunkAt = chunk.at;
  ring.push(chunk);
  const cutoff = chunk.at - RING_MS;
  while (ring.length && ring[0].at < cutoff) ring.shift();
  for (const listener of listeners) listener(chunk);
}

/** The wake listener stopped (page hidden, quiet hours, an error): there's no shared sound. */
export function micStopped(): void {
  ring = [];
  lastChunkAt = 0;
}

/** True while the wake listener's microphone is running and handing sound over. */
export function sharedMicLive(): boolean {
  return lastChunkAt > 0 && performance.now() - lastChunkAt < 500;
}

function rms(samples: Float32Array): number {
  let sum = 0;
  for (const sample of samples) sum += sample * sample;
  return Math.sqrt(sum / Math.max(1, samples.length));
}

export interface SharedRecording {
  /** Stops listening and returns the clip (Ogg Opus, else WAV), or null if there was nothing. */
  stop(): Promise<Blob | null>;
  /** The clip so far (Ogg Opus, else WAV), while it keeps recording; null if there's nothing yet. */
  peek(): Blob | null;
  /** Throws it away. */
  cancel(): void;
  /** Whether it's being encoded as Opus (else WAV, and there are no packets for live transcription). */
  readonly opus: boolean;
}

/**
 * Records from the shared microphone. `preRollMs` of sound from before now is
 * included (for a wake: the words right after the name). `onLevel` gets each
 * chunk's loudness and duration, and how far into the recording it ends (ms),
 * for the end-of-speech check. `onPacket` gets each Opus packet as it's made
 * (live transcription); the recording's `opus` says whether there will be any.
 */
export function recordSharedMic(options: {
  preRollMs: number;
  maxMs: number;
  onLevel: (level: number, ms: number, atMs: number) => void;
  onPacket?: (data: Uint8Array, atMs: number) => void;
}): SharedRecording {
  const now = performance.now();
  const chunks: Chunk[] = ring.filter(chunk => chunk.at >= now - options.preRollMs);
  let total = chunks.reduce((ms, chunk) => ms + (chunk.samples.length / chunk.rate) * 1000, 0);
  let done = false;
  // Opus, encoded as the sound arrives (lib/kioskOpus.ts), when this browser can; WAV otherwise.
  const rate = chunks[0]?.rate ?? ring[ring.length - 1]?.rate ?? 0;
  const opus: OpusClip | null = rate && opusReady.get(rate) === true ? startOpusClip(rate, options.onPacket) : null;
  if (rate) void checkOpus(rate);
  for (const chunk of chunks) if (chunk.rate === rate) opus?.add(chunk.samples);
  const listener = (chunk: Chunk) => {
    if (done || total >= options.maxMs) return;
    chunks.push(chunk);
    if (chunk.rate === rate) opus?.add(chunk.samples);
    const ms = (chunk.samples.length / chunk.rate) * 1000;
    total += ms;
    options.onLevel(rms(chunk.samples), ms, total);
  };
  listeners.add(listener);
  const finish = () => {
    done = true;
    listeners.delete(listener);
  };
  return {
    async stop() {
      finish();
      if (!chunks.length) { opus?.cancel(); return null; }
      return (await opus?.finish()) ?? encodeWav(chunks);
    },
    peek() {
      if (!chunks.length) return null;
      return opus?.peek() ?? encodeWav(chunks.slice());
    },
    cancel() {
      finish();
      opus?.cancel();
    },
    opus: opus !== null,
  };
}

/** Whether Opus works at a rate, once known (asked in the background, so a recording never waits on it). */
const opusReady = new Map<number, boolean>();
function checkOpus(rate: number): Promise<void> {
  if (opusReady.has(rate)) return Promise.resolve();
  return opusSupported(rate).then(ok => { opusReady.set(rate, ok); });
}
/** Ask early (the wake listener starting), so the first Talk already sends Opus. */
export function prepareClipEncoding(rate: number): void {
  void checkOpus(rate);
}

/** Joins the chunks, brings them down to 16 kHz and wraps them as a plain PCM WAV. */
export function encodeWav(chunks: Array<{ samples: Float32Array; rate: number }>): Blob {
  const parts = chunks.map(chunk => resample(chunk.samples, chunk.rate));
  const length = parts.reduce((sum, part) => sum + part.length, 0);
  const buffer = new ArrayBuffer(44 + length * 2);
  const view = new DataView(buffer);
  const text = (at: number, value: string) => { for (let i = 0; i < value.length; i++) view.setUint8(at + i, value.charCodeAt(i)); };
  text(0, "RIFF");
  view.setUint32(4, 36 + length * 2, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, OUT_RATE, true);
  view.setUint32(28, OUT_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, length * 2, true);
  let offset = 44;
  for (const part of parts) {
    for (const sample of part) {
      const clamped = Math.max(-1, Math.min(1, sample));
      view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
      offset += 2;
    }
  }
  return new Blob([buffer], { type: "audio/wav" });
}

function resample(samples: Float32Array, rate: number): Float32Array {
  if (rate === OUT_RATE) return samples;
  const ratio = rate / OUT_RATE;
  const out = new Float32Array(Math.floor(samples.length / ratio));
  for (let i = 0; i < out.length; i++) {
    // Averaging the span is a cheap low-pass, so higher rates don't alias.
    const from = Math.floor(i * ratio);
    const to = Math.min(samples.length, Math.max(from + 1, Math.floor((i + 1) * ratio)));
    let sum = 0;
    for (let j = from; j < to; j++) sum += samples[j];
    out[i] = sum / (to - from);
  }
  return out;
}

let wakeHeardAt = 0;
let wakeSpotLagMs: number | null = null;
/** The wake listener heard the name (performance.now()), and how far behind real time it was; `byVoice` when a taught voice heard it. */
export function noteWakeHeard(at: number, spotLagMs: number | null, byVoice = false): void {
  wakeHeardAt = at;
  wakeSpotLagMs = spotLagMs;
  if (byVoice) wakeStatsNow.voiceWakes += 1;
}
/** How many taught voices (Settings → Voice) the listener is matching. */
export function noteTaughtVoices(count: number): void {
  wakeStatsNow.voices = count;
}
/** The last wake, if it was within `withinMs`. */
export function recentWake(withinMs = 1_500): { at: number; spotLagMs: number | null } | null {
  return wakeHeardAt && performance.now() - wakeHeardAt < withinMs ? { at: wakeHeardAt, spotLagMs: wakeSpotLagMs } : null;
}

// ---- Anonymous listening stats, sent with each /command so the real tablet's
// numbers show up in the server log (numbers only: no audio, no words). ----
const wakeStatsNow = { wakes: 0, taps: 0, voiceWakes: 0, voices: 0, load: null as number | null, workerGap: null as number | null, rate: 0, ns: -1, agc: -1, ec: -1, gapMax: 0, gapAt: 0 };
/** What the microphone actually gave the wake listener (browsers may ignore what was asked for). */
export function noteMicSettings(track: MediaStreamTrack | undefined, rate: number): void {
  const settings = (track?.getSettings?.() ?? {}) as MediaTrackSettings;
  const flag = (value: unknown) => (typeof value === "boolean" ? (value ? 1 : 0) : -1);
  wakeStatsNow.rate = rate;
  wakeStatsNow.ns = flag(settings.noiseSuppression);
  wakeStatsNow.agc = flag(settings.autoGainControl);
  wakeStatsNow.ec = flag(settings.echoCancellation);
}
/** The listener's share of one core over the last 30 s. */
export function noteWakeLoad(load: number, workerGapMs: number | null): void {
  wakeStatsNow.load = load;
  // The longest wait between chunks reaching the listener straight from the audio thread (last 30 s).
  if (workerGapMs !== null) wakeStatsNow.workerGap = workerGapMs;
}
/** Time between two 20 ms microphone pieces reaching the page; much more than 20 means the page was too busy. Kept for 5 minutes. */
export function noteChunkGap(ms: number): void {
  const now = Date.now();
  if (now - wakeStatsNow.gapAt > 5 * 60_000) wakeStatsNow.gapMax = 0;
  if (ms >= wakeStatsNow.gapMax) { wakeStatsNow.gapMax = ms; wakeStatsNow.gapAt = now; }
}
/** A conversation started by the name or by a tap (counted since the page loaded). */
export function noteTurnStart(byWake: boolean): void {
  if (byWake) wakeStatsNow.wakes += 1; else wakeStatsNow.taps += 1;
}
// Which tab was showing, as a number (the log keeps numbers only).
const TAB_CODES: Record<string, number> = { home: 0, calendar: 1, chores: 2, meals: 3, music: 4, teams: 5, sitter: 6, maintenance: 7 };
let screenTab = -1;
export function noteScreenTab(tab: string): void { screenTab = TAB_CODES[tab] ?? 9; }

export function wakeStats(): Record<string, number> {
  const out: Record<string, number> = { wakeCount: wakeStatsNow.wakes, tapCount: wakeStatsNow.taps, musicOn: musicLikelyPlaying() ? 1 : 0 };
  if (screenTab >= 0) out.tab = screenTab;
  // Wakes heard by a taught voice rather than the keyword listener, and how many voices are taught.
  if (wakeStatsNow.voices > 0) { out.taughtVoices = wakeStatsNow.voices; out.voiceWakeCount = wakeStatsNow.voiceWakes; }
  if (wakeStatsNow.load !== null) out.wakeLoad = wakeStatsNow.load;
  if (wakeStatsNow.workerGap !== null) out.workerGapMs = Math.round(wakeStatsNow.workerGap);
  if (wakeStatsNow.rate) {
    out.micRate = wakeStatsNow.rate;
    out.maxChunkGapMs = Math.round(wakeStatsNow.gapMax);
    for (const [key, value] of [["micNs", wakeStatsNow.ns], ["micAgc", wakeStatsNow.agc], ["micEc", wakeStatsNow.ec]] as const) if (value >= 0) out[key] = value;
  }
  return out;
}

/** Wake timings for tuning on the real tablet (numbers only), kept on window for the console and sent with the warm-up. */
export interface WakeTiming { spotMs: number; chimeMs: number; recordingMs: number; load: number | null }
export function noteWakeTiming(timing: WakeTiming): void {
  const w = window as unknown as { __homehubWakeTimings?: WakeTiming[] };
  w.__homehubWakeTimings = [...(w.__homehubWakeTimings ?? []), timing].slice(-20);
}

// ---- Dev only: keep a test browser off the real microphone ----
// Open /kiosk?mic=off once (remembered for the tab; ?mic=on undoes it) and the
// wake listener and Talk get a quiet made-up tone instead of asking for the
// microphone, so browser-pane tests never see the permission prompt. Talk then
// runs as usual (stub /transcribe). Production builds ignore all of this.
const DEV_MIC_KEY = "homehub.dev.micOff";

function devMicOff(): boolean {
  if (!import.meta.env.DEV) return false;
  try {
    const wanted = new URLSearchParams(window.location.search).get("mic");
    if (wanted === "off") window.sessionStorage.setItem(DEV_MIC_KEY, "1");
    if (wanted === "on") window.sessionStorage.removeItem(DEV_MIC_KEY);
    return window.sessionStorage.getItem(DEV_MIC_KEY) === "1";
  } catch {
    return false;
  }
}

/** The microphone, or in a dev tab opened with ?mic=off, a quiet tone that never asks for it. */
export function openMicrophone(): Promise<MediaStream> {
  if (devMicOff()) {
    const context = new AudioContext();
    const tone = context.createOscillator();
    const level = context.createGain();
    level.gain.value = 0.002;
    const out = context.createMediaStreamDestination();
    tone.connect(level).connect(out);
    tone.start();
    // Tests can "talk" by raising it for a moment (window.__devMicLevels: every tone opened).
    const levels = ((window as unknown as { __devMicLevels?: GainNode[] }).__devMicLevels ??= []);
    levels.push(level);
    return Promise.resolve(out.stream);
  }
  // Noise suppression off: it learns the room's noise and squashes the first
  // syllables after a quiet spell, which is exactly where a short wake name is
  // (speech-to-text also tends to do better without it). Echo cancellation
  // stays on so the screen's own voice doesn't wake or interrupt it, and gain
  // control stays on because quiet, across-the-room speech is what the wake
  // model misses most. What the tablet actually applied goes in the /command
  // log line (micNs, micAgc, micEc).
  return navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: true, channelCount: 1 } });
}
