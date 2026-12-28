// The game hype's sounds: a war horn, drums, a stadium's clap, a crowd, an
// arena groove, howls and a buzzer. Everything is synthesized here from
// oscillators and noise (no files, recordings or samples), and the riff and
// horn call are our own: never copy a team's, league's or song's audio or
// tune.
//
// Each cue is rendered once by an OfflineAudioContext (off the main thread)
// into an AudioBuffer and kept, so playing one is a single buffer source.
// Random parts come from a fixed seed, so a cue sounds the same every time.
// `dev/game-sounds-render.mjs` renders them all to WAV and measures them; run
// it after changing anything here.

import { gameHypeMix, holdKioskSound, kioskAudioContext } from "@/lib/kioskAudio";

export type GameSoundCue =
  | "basketball-open" | "basketball-sting" | "basketball-close"
  | "viking-open" | "viking-skol-beat" | "viking-close"
  | "news-open" | "news-close"
  | "crowd-bed";

/** How long each cue lasts, tail included (ms). */
export const GAME_SOUND_MS: Record<GameSoundCue, number> = {
  "basketball-open": 6_000,
  "basketball-sting": 1_500,
  "basketball-close": 6_400,
  "viking-open": 6_200,
  "viking-skol-beat": 3_000,
  "viking-close": 6_400,
  "news-open": 3_000,
  "news-close": 2_600,
  "crowd-bed": 8_000,
};

/** In "viking-skol-beat", when the stadium's clap and the crowd's vowel land: a spoken "Skol!" belongs here. */
export const SKOL_CLAP_AT_MS = 1_350;

// ── Playing ─────────────────────────────────────────────────────────────────

/** stopGameSounds fades over this long, so stopping never clicks. */
const STOP_FADE_S = 0.025;
/** The crowd bed comes and goes gently. */
const BED_FADE_S = 0.4;

interface Playing { stop: (fadeS: number) => void }
const playing = new Set<Playing>();
/** Bumped by stopGameSounds, so a cue still being prepared never starts. */
let stops = 0;
/** Plays waiting for their cue to be made: a stop lets go of them at once. */
const waiting = new Set<() => void>();

/** Starts a finished buffer; `ended` runs once, when it's over or stopped. */
function start(ctx: AudioContext, buffer: AudioBuffer, loop: boolean, ended: () => void): Playing {
  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.loop = loop;
  const gain = ctx.createGain();
  source.connect(gain).connect(gameHypeMix(ctx));
  const at = ctx.currentTime + 0.02;
  if (loop) {
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(1, at + BED_FADE_S);
  } else {
    gain.gain.setValueAtTime(1, at);
  }
  // Counts as the screen's own sound, but the wake listener still hears "stop".
  const release = holdKioskSound();
  let timer: number | null = null;
  let over = false;
  const finish = () => {
    if (over) return;
    over = true;
    if (timer !== null) window.clearTimeout(timer);
    playing.delete(entry);
    release();
    ended();
  };
  const entry: Playing = {
    stop: fadeS => {
      if (over) return;
      const now = ctx.currentTime;
      // Where the bed's fade-in has got to (a cue's gain is always 1).
      const level = loop ? Math.min(1, Math.max(0, (now - at) / BED_FADE_S)) : 1;
      gain.gain.cancelScheduledValues(now);
      gain.gain.setValueAtTime(level, now);
      gain.gain.linearRampToValueAtTime(0, now + fadeS);
      try {
        source.stop(now + fadeS + 0.01);
      } catch {
        // Already over.
      }
      finish();
    },
  };
  playing.add(entry);
  if (!loop) {
    source.addEventListener("ended", finish, { once: true });
    timer = window.setTimeout(finish, buffer.duration * 1000 + 60);
  }
  source.start(at);
  return entry;
}

/**
 * Plays one cue; resolves when it's over or stopped, and at once (silent)
 * while sound is locked. The caller keeps it out of quiet hours. The first
 * play of a cue nobody prepared waits for it to be made (well under a second);
 * the rest of its set is then made in the background.
 */
export async function playGameSound(cue: GameSoundCue): Promise<void> {
  const ctx = kioskAudioContext();
  if (!ctx || ctx.state !== "running") return;
  const token = stops;
  const buffer = await new Promise<AudioBuffer | null>(resolve => {
    const letGo = () => { waiting.delete(letGo); resolve(null); };
    waiting.add(letGo);
    void gameSoundBuffer(cue, ctx.sampleRate).then(ready => { waiting.delete(letGo); resolve(ready); });
  });
  if (!buffer || token !== stops || ctx.state !== "running") return;
  await new Promise<void>(resolve => {
    start(ctx, buffer, false, resolve);
    void prepareGameSounds(cue.startsWith("viking") ? "viking" : "basketball");
  });
}

/** A quiet crowd under the talking, until the returned stop is called (or stopGameSounds). */
export function startCrowdBed(): () => void {
  const ctx = kioskAudioContext();
  if (!ctx || ctx.state !== "running") return () => undefined;
  const token = stops;
  let stopped = false;
  let entry: Playing | null = null;
  void gameSoundBuffer("crowd-bed", ctx.sampleRate).then(buffer => {
    if (!buffer || stopped || token !== stops || ctx.state !== "running") return;
    entry = start(ctx, buffer, true, () => undefined);
  });
  return () => {
    stopped = true;
    entry?.stop(BED_FADE_S);
  };
}

/** Silences every cue and the crowd bed within about 50 ms, and lets go of anything waiting on them. */
export function stopGameSounds(): void {
  stops += 1;
  for (const letGo of [...waiting]) letGo();
  for (const entry of [...playing]) entry.stop(STOP_FADE_S);
}

// ── Making the buffers ──────────────────────────────────────────────────────

type SoundSet = "viking" | "basketball" | "news";
const SETS: Record<SoundSet, GameSoundCue[]> = {
  viking: ["viking-open", "viking-skol-beat", "viking-close"],
  basketball: ["basketball-open", "basketball-sting", "basketball-close"],
  news: ["news-open", "news-close"],
};

let made = new Map<GameSoundCue, Promise<AudioBuffer | null>>();
let madeRate = 0;
/** Renders run one at a time, so the tablet never works on two at once. */
let renders: Promise<unknown> = Promise.resolve();

function gameSoundBuffer(cue: GameSoundCue, rate: number): Promise<AudioBuffer | null> {
  if (rate !== madeRate) {
    made = new Map();
    madeRate = rate;
  }
  const known = made.get(cue);
  if (known) return known;
  const sounds = made;
  const next = renders.then(() => renderGameSound(cue, rate)).catch(() => {
    // No offline rendering here: silent, and tried again next time.
    sounds.delete(cue);
    return null;
  });
  renders = next;
  sounds.set(cue, next);
  return next;
}

/**
 * Makes a set's cues ahead of time (when the game's pop-up comes up, say), so
 * the first one starts at once. Works while sound is still locked. Safe to
 * call often: each cue is made once.
 */
export async function prepareGameSounds(set: SoundSet): Promise<void> {
  const ctx = kioskAudioContext();
  if (!ctx) return;
  await Promise.all([...SETS[set], ...(set === "news" ? [] : ["crowd-bed" as const])].map(cue => gameSoundBuffer(cue, ctx.sampleRate)));
}

/** One cue, made from scratch (the playing code keeps them; also used by dev/game-sounds-render.mjs). */
export async function renderGameSound(cue: GameSoundCue, rate: number): Promise<AudioBuffer> {
  const recipe = RECIPES[cue];
  const seconds = GAME_SOUND_MS[cue] / 1000;
  const loop = cue === "crowd-bed";
  const ctx = new OfflineAudioContext(2, Math.ceil((seconds + (loop ? LOOP_OVERLAP_S : 0)) * rate), rate);
  const stage = makeStage(ctx, recipe.seed, recipe.hall);
  recipe.build(stage);
  const raw = await ctx.startRendering();
  return loop ? finishLoop(raw, seconds, recipe.level) : finishCue(raw, recipe.level, recipe.ceiling ?? CEILING);
}

/** Highest sample a finished cue may have (about -1.6 dBFS). */
const CEILING = 0.83;
const LOOP_OVERLAP_S = 1;
const LIMIT_BLOCK = 64;

/** Level, a look-ahead limiter that can't overshoot, and soft ends. */
function finishCue(buffer: AudioBuffer, level: number, ceiling: number): AudioBuffer {
  const channels = [buffer.getChannelData(0), buffer.getChannelData(1)];
  const length = buffer.length;
  const blocks = Math.ceil(length / LIMIT_BLOCK);
  const allowed = new Float32Array(blocks + 1).fill(1);
  for (let b = 0; b < blocks; b++) {
    let peak = 0;
    const end = Math.min(length, (b + 1) * LIMIT_BLOCK);
    for (const data of channels) for (let i = b * LIMIT_BLOCK; i < end; i++) peak = Math.max(peak, Math.abs(data[i]));
    if (peak * level > ceiling) allowed[b] = ceiling / (peak * level);
  }
  // Eases down over about 5 ms before a peak and back up over about 150 ms.
  for (let b = blocks - 1; b >= 0; b--) allowed[b] = Math.min(allowed[b], allowed[b + 1] * 1.12);
  for (let b = 1; b <= blocks; b++) allowed[b] = Math.min(allowed[b], allowed[b - 1] * 1.007);
  const fadeIn = Math.round(buffer.sampleRate * 0.004);
  const fadeOut = Math.round(buffer.sampleRate * 0.35);
  for (const data of channels) {
    for (let b = 0; b < blocks; b++) {
      const from = Math.min(allowed[Math.max(0, b - 1)], allowed[b]);
      const step = (Math.min(allowed[b], allowed[b + 1]) - from) / LIMIT_BLOCK;
      const first = b * LIMIT_BLOCK;
      const end = Math.min(length, first + LIMIT_BLOCK);
      for (let i = first; i < end; i++) data[i] *= level * (from + step * (i - first));
    }
    for (let i = 0; i < fadeIn; i++) data[i] *= i / fadeIn;
    for (let i = 0; i < fadeOut; i++) data[length - 1 - i] *= (1 - Math.cos((Math.PI * i) / fadeOut)) / 2;
  }
  return buffer;
}

/** Folds the extra second at the end over the start, so the loop has no seam. */
function finishLoop(raw: AudioBuffer, seconds: number, level: number): AudioBuffer {
  const rate = raw.sampleRate;
  const length = Math.round(seconds * rate);
  const overlap = Math.min(raw.length - length, length);
  const out = new AudioBuffer({ numberOfChannels: 2, length, sampleRate: rate });
  for (let channel = 0; channel < 2; channel++) {
    const from = raw.getChannelData(channel);
    const to = out.getChannelData(channel);
    for (let i = 0; i < length; i++) to[i] = from[i] * level;
    for (let i = 0; i < overlap; i++) {
      const turn = (i / overlap) * (Math.PI / 2);
      to[i] = (from[i] * Math.sin(turn) + from[length + i] * Math.cos(turn)) * level;
    }
  }
  return out;
}

// ── The stage: buses, noise and a hall ──────────────────────────────────────

interface Stage {
  ctx: OfflineAudioContext;
  random: () => number;
  /** Straight to the mix. */
  dry: AudioNode;
  /** Into the hall. */
  hall: AudioNode;
  /** Four seconds of stereo white noise. */
  noise: AudioBuffer;
}

interface HallShape { seconds: number; dark: number; wet: number }

function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function makeStage(ctx: OfflineAudioContext, seed: number, shape: HallShape): Stage {
  const random = seeded(seed);
  const noise = ctx.createBuffer(2, ctx.sampleRate * 4, ctx.sampleRate);
  for (let channel = 0; channel < 2; channel++) {
    const data = noise.getChannelData(channel);
    for (let i = 0; i < data.length; i++) data[i] = random() * 2 - 1;
  }

  // Everything → no rumble or DC → glue → soft edges → out.
  const mix = ctx.createGain();
  // Headroom, so hits stay hits: the last few dB come from finishCue.
  mix.gain.value = 0.42;
  const rumble = filter(ctx, "highpass", 38, 0.7);
  const glue = ctx.createDynamicsCompressor();
  glue.threshold.value = -12;
  glue.knee.value = 12;
  glue.ratio.value = 2;
  glue.attack.value = 0.008;
  glue.release.value = 0.16;
  const edges = ctx.createWaveShaper();
  edges.curve = softCurve(0.9);
  mix.connect(rumble).connect(glue).connect(edges).connect(filterTo(ctx, "highpass", 25, 0.7, ctx.destination));

  const hall = ctx.createGain();
  const room = ctx.createConvolver();
  room.buffer = hallImpulse(ctx, random, shape);
  const wet = ctx.createGain();
  wet.gain.value = shape.wet;
  hall.connect(filterTo(ctx, "highpass", 110, 0.7, room));
  room.connect(wet).connect(mix);
  return { ctx, random, dry: mix, hall, noise };
}

/** A big room made of fading noise that darkens as it dies, plus a few early walls. */
function hallImpulse(ctx: OfflineAudioContext, random: () => number, shape: HallShape): AudioBuffer {
  const rate = ctx.sampleRate;
  const length = Math.round(shape.seconds * rate);
  const impulse = ctx.createBuffer(2, length, rate);
  for (let channel = 0; channel < 2; channel++) {
    const data = impulse.getChannelData(channel);
    let low = 0;
    for (let i = 0; i < length; i++) {
      const t = i / rate;
      const open = Math.max(0.06, 0.75 * Math.exp(-t * shape.dark));
      low += open * (random() * 2 - 1 - low);
      // 60 dB down at the end; the wash takes 25 ms to build.
      data[i] = low * Math.exp((-6.9 * t) / shape.seconds) * Math.min(1, 0.15 + t / 0.03) * (1 / Math.sqrt(open));
    }
    for (let wall = 0; wall < 7; wall++) {
      const at = Math.round((0.011 + 0.013 * wall + random() * 0.012) * rate);
      if (at < length) data[at] += (random() < 0.5 ? -1 : 1) * 4.5 * Math.pow(0.8, wall);
    }
  }
  return impulse;
}

function softCurve(drive: number): Float32Array<ArrayBuffer> {
  const curve = new Float32Array(2049);
  const top = Math.tanh(drive);
  for (let i = 0; i < curve.length; i++) curve[i] = Math.tanh(drive * (i / 1024 - 1)) / top;
  return curve;
}

function filter(ctx: BaseAudioContext, type: BiquadFilterType, frequency: number, q: number, gainDb = 0): BiquadFilterNode {
  const node = ctx.createBiquadFilter();
  node.type = type;
  node.frequency.value = frequency;
  node.Q.value = q;
  node.gain.value = gainDb;
  return node;
}

function filterTo(ctx: BaseAudioContext, type: BiquadFilterType, frequency: number, q: number, to: AudioNode): BiquadFilterNode {
  const node = filter(ctx, type, frequency, q);
  node.connect(to);
  return node;
}

function gainTo(ctx: BaseAudioContext, level: number, ...to: AudioNode[]): GainNode {
  const node = ctx.createGain();
  node.gain.value = level;
  for (const target of to) node.connect(target);
  return node;
}

function panTo(ctx: BaseAudioContext, pan: number, to: AudioNode): StereoPannerNode {
  const node = ctx.createStereoPanner();
  node.pan.value = pan;
  node.connect(to);
  return node;
}

type Points = ReadonlyArray<readonly [at: number, value: number]>;

/** Straight lines between points (absolute seconds); a point never lands before the one ahead of it. */
function lines(param: AudioParam, points: Points): void {
  let last = 0;
  points.forEach(([at, value], index) => {
    last = Math.max(last, at);
    if (index === 0) param.setValueAtTime(value, last);
    else param.linearRampToValueAtTime(value, last);
  });
}

/** Both the dry mix and some hall. */
function out(stage: Stage, dry: number, hall: number): GainNode {
  const node = stage.ctx.createGain();
  send(stage, node, dry, stage.dry);
  send(stage, node, hall, stage.hall);
  return node;
}
function send(stage: Stage, from: AudioNode, level: number, to: AudioNode): void {
  if (level > 0) from.connect(gainTo(stage.ctx, level, to));
}

function noiseSource(stage: Stage, at: number, seconds: number): AudioBufferSourceNode {
  const source = stage.ctx.createBufferSource();
  source.buffer = stage.noise;
  source.loop = true;
  source.start(Math.max(0, at), stage.random() * 3.5);
  source.stop(at + seconds);
  return source;
}

// ── Instruments ─────────────────────────────────────────────────────────────

/** A short burst of filtered noise that dies away. */
function burst(stage: Stage, to: AudioNode, at: number, type: BiquadFilterType, frequency: number, q: number, level: number, decay: number): void {
  const gain = stage.ctx.createGain();
  gain.gain.setValueAtTime(0, at);
  gain.gain.linearRampToValueAtTime(level, at + 0.002);
  gain.gain.setTargetAtTime(0, at + 0.002, decay / 3);
  noiseSource(stage, at, decay * 2.5).connect(filterTo(stage.ctx, type, frequency, q, gain));
  gain.connect(to);
}

/** One tone of a drum: a pitch that drops as it dies. */
function thud(stage: Stage, to: AudioNode, at: number, wave: OscillatorType, from: number, down: number, level: number, decay: number): void {
  const tone = stage.ctx.createOscillator();
  tone.type = wave;
  tone.frequency.setValueAtTime(from, at);
  tone.frequency.exponentialRampToValueAtTime(down, at + 0.09);
  const gain = stage.ctx.createGain();
  gain.gain.setValueAtTime(0, at);
  gain.gain.linearRampToValueAtTime(level, at + 0.003);
  gain.gain.setTargetAtTime(0, at + 0.012, decay / 3);
  tone.connect(gain).connect(to);
  tone.start(at);
  tone.stop(at + decay * 2.6);
}

/**
 * A row of big skin drums struck together. The boom is under what a tablet's
 * speaker can move, so the skins' own tones (150–450 Hz) and the drive's
 * harmonics carry the weight there.
 */
function warDrums(stage: Stage, at: number, level: number, hall = 0.5, long = 1): void {
  const { ctx, random } = stage;
  const bus = out(stage, 0.8 * level, hall * level);
  for (const [tune, pan, late] of [[1, 0, 0], [1.16, -0.6, 0.011], [0.87, 0.6, 0.019]] as const) {
    const drive = ctx.createWaveShaper();
    drive.curve = softCurve(1.7);
    drive.connect(panTo(ctx, pan, bus));
    const when = at + late + random() * 0.004;
    const main = pan === 0 ? 1 : 0.55;
    // Only the middle drum has the boom: three of them beat against each other.
    if (pan === 0) thud(stage, drive, when, "sine", 150, 62, 0.5, 0.42 * long);
    thud(stage, drive, when, "triangle", 290 * tune, 172 * tune, 0.42 * main, 0.36 * long);
    thud(stage, drive, when, "triangle", 470 * tune, 318 * tune, 0.24 * main, 0.2 * long);
    burst(stage, drive, when, "bandpass", 480 * tune, 0.7, 0.95 * main, 0.1);
    burst(stage, drive, when, "bandpass", 1900, 0.7, 0.75 * main, 0.035);
    burst(stage, drive, when, "highpass", 3500, 0.7, 0.2 * main, 0.012);
  }
}

/** A tight kick with enough click and middle to be heard on a small speaker. */
function kick(stage: Stage, at: number, level: number): void {
  const drive = stage.ctx.createWaveShaper();
  drive.curve = softCurve(2);
  drive.connect(out(stage, 0.7 * level, 0.08 * level));
  thud(stage, drive, at, "sine", 220, 64, 0.6, 0.2);
  thud(stage, drive, at, "triangle", 480, 190, 0.5, 0.1);
  burst(stage, drive, at, "bandpass", 3000, 0.7, 0.8, 0.014);
}

/** Hundreds of feet on a wooden floor: low, woody, a little apart. */
function stomp(stage: Stage, at: number, level: number): void {
  const bus = out(stage, 0.7 * level, 0.35 * level);
  for (let i = 0; i < 9; i++) {
    const when = at + stage.random() * 0.03;
    burst(stage, panTo(stage.ctx, stage.random() * 1.6 - 0.8, bus), when, "bandpass", 150 + stage.random() * 230, 1.6, 1.1, 0.09);
  }
  thud(stage, bus, at + 0.008, "sine", 150, 70, 0.6, 0.2);
}

function snare(stage: Stage, at: number, level: number): void {
  const bus = out(stage, 0.6 * level, 0.3 * level);
  thud(stage, bus, at, "triangle", 330, 195, 0.6, 0.12);
  burst(stage, bus, at, "highpass", 1500, 0.7, 0.55, 0.16);
  burst(stage, bus, at, "bandpass", 900, 0.8, 0.5, 0.07);
}

/**
 * A whole stand clapping once: each pair of hands is its own tiny burst with
 * its own tone (cupped or flat), place, distance and lateness.
 */
function clapCrowd(stage: Stage, hands: number, spread: number): AudioBuffer {
  const { ctx, random } = stage;
  const rate = ctx.sampleRate;
  const buffer = ctx.createBuffer(2, Math.ceil((spread + 0.12) * rate), rate);
  const left = buffer.getChannelData(0);
  const right = buffer.getChannelData(1);
  for (let hand = 0; hand < hands; hand++) {
    // Most land together, with stragglers after.
    const late = Math.pow(random(), 2.5) * spread;
    const near = Math.pow(random(), 3);
    const level = (0.18 + 0.82 * near) * (0.7 + random() * 0.5);
    const cupped = random() < 0.55;
    const tone = cupped ? 480 + random() * 650 : 1150 + random() * 1700;
    const decay = (cupped ? 0.011 : 0.006) * (0.8 + random() * 0.6);
    const pan = random();
    const toLeft = level * Math.cos((pan * Math.PI) / 2);
    const toRight = level * Math.sin((pan * Math.PI) / 2);
    const turn = (2 * Math.PI * tone) / rate;
    const ring = Math.exp((-Math.PI * tone) / (cupped ? 1.7 : 1.3) / rate);
    const b1 = 2 * ring * Math.cos(turn);
    const b2 = -ring * ring;
    const input = (1 - ring) * 1.6;
    const first = Math.floor(late * rate);
    const wide = Math.floor((pan - 0.5) * 0.0012 * rate);
    const samples = Math.floor(decay * 7 * rate);
    let y1 = 0;
    let y2 = 0;
    let x2 = 0;
    let x1 = 0;
    for (let i = 0; i < samples; i++) {
      const x = (random() * 2 - 1) * Math.exp(-i / (decay * rate));
      const y = input * (x - x2) + b1 * y1 + b2 * y2;
      x2 = x1;
      x1 = x;
      y2 = y1;
      y1 = y;
      const l = first + i + Math.max(0, wide);
      const r = first + i + Math.max(0, -wide);
      if (l < left.length) left[l] += y * toLeft;
      if (r < right.length) right[r] += y * toRight;
    }
  }
  let peak = 0;
  for (const data of [left, right]) for (let i = 0; i < data.length; i++) peak = Math.max(peak, Math.abs(data[i]));
  for (const data of [left, right]) for (let i = 0; i < data.length; i++) data[i] /= peak || 1;
  return buffer;
}

function clap(stage: Stage, hands: AudioBuffer, at: number, level: number, hall: number, body = 0.5): void {
  const source = stage.ctx.createBufferSource();
  source.buffer = hands;
  // A hair faster or slower each time, so no two are the same.
  source.playbackRate.value = 0.96 + stage.random() * 0.08;
  source.connect(out(stage, level, hall * level));
  source.start(at);
  // The air a stadium of hands moves: a short, low-middle whump.
  if (body > 0) burst(stage, out(stage, level * body, level * body * 0.6), at + 0.006, "bandpass", 330, 0.8, 1.5, 0.11);
}

const OH: ReadonlyArray<readonly [number, number, number]> = [[540, 3.6, 1], [930, 5, 0.62], [2500, 6, 0.17]];
const AH: ReadonlyArray<readonly [number, number, number]> = [[760, 3.4, 1], [1250, 4.5, 0.66], [2700, 6, 0.24]];

interface ChoirOptions {
  at: number; seconds: number; level: number; voices: number;
  vowel: ReadonlyArray<readonly [number, number, number]>;
  /** The voices' pitches (Hz) spread over this range. */
  low: number; high: number;
  hall: number;
  /** How raggedly they come in (s). */
  ragged: number;
  /** Close into an "l": the vowel's first formant drops at the end. */
  close?: boolean;
  /** Pitch at the end against the start. */
  fall?: number;
}

/** Many people on one vowel, each a buzzy voice with its own pitch, timing and wobble, in six groups of slightly different throats. */
function choir(stage: Stage, options: ChoirOptions): void {
  const { ctx, random } = stage;
  const { at, seconds, voices, vowel, low, high, ragged } = options;
  const bus = out(stage, options.level, options.hall * options.level);
  const groups = 6;
  for (let group = 0; group < groups; group++) {
    const place = panTo(ctx, ((group + 0.5) / groups) * 1.7 - 0.85, bus);
    const throat = ctx.createGain();
    const size = 0.9 + random() * 0.22;
    for (const [frequency, q, level] of vowel) {
      const formant = filter(ctx, "bandpass", frequency * size, q);
      if (options.close) {
        lines(formant.frequency, [[at + seconds * 0.55, frequency * size], [at + seconds * 0.95, frequency * size * 0.72]]);
      }
      throat.connect(formant).connect(gainTo(ctx, level, place));
    }
    // A shout is part breath.
    const breath = ctx.createGain();
    lines(breath.gain, [[at, 0], [at + 0.05, 0.5], [at + seconds * 0.5, 0.3], [at + seconds, 0]]);
    noiseSource(stage, at, seconds).connect(breath).connect(throat);
    for (let voice = 0; voice < Math.ceil(voices / groups); voice++) {
      const begin = at + Math.pow(random(), 1.5) * ragged;
      const end = at + seconds * (0.8 + random() * 0.2);
      const pitch = low * Math.pow(high / low, random());
      const singer = ctx.createOscillator();
      singer.type = "sawtooth";
      const curve: Array<[number, number]> = [[begin, pitch * 0.88], [begin + 0.07, pitch * 1.05]];
      const fall = options.fall ?? 0.86;
      for (let t = 0.17; begin + t < end; t += 0.09) {
        const through = t / (end - begin);
        curve.push([begin + t, pitch * (1 + (fall - 1) * through * through) * (0.982 + random() * 0.036)]);
      }
      lines(singer.frequency, curve);
      const gain = ctx.createGain();
      const loud = (0.5 + random() * 0.6) / Math.sqrt(voices / groups);
      lines(gain.gain, [[begin, 0], [begin + 0.035 + random() * 0.03, loud], [begin + (end - begin) * 0.6, loud * 0.8], [end, 0]]);
      singer.connect(gain).connect(throat);
      singer.start(begin);
      singer.stop(end);
    }
  }
}

/** "Skol" by a stadium: a hiss and a knock from many mouths, then "oh" closing into "l". */
function skolShout(stage: Stage, at: number, level: number): void {
  const { ctx, random } = stage;
  const bus = out(stage, level, level * 0.5);
  for (let i = 0; i < 10; i++) {
    const place = panTo(ctx, random() * 1.8 - 0.9, bus);
    const begin = at - 0.17 + random() * 0.05;
    const hiss = ctx.createGain();
    lines(hiss.gain, [[begin, 0], [begin + 0.035, 0.09], [begin + 0.08, 0.09], [begin + 0.1, 0]]);
    noiseSource(stage, begin, 0.11).connect(filterTo(ctx, "bandpass", 5200 + random() * 1800, 1.4, hiss));
    hiss.connect(place);
    burst(stage, place, at - 0.025 + random() * 0.03, "bandpass", 1500 + random() * 500, 2, 0.22, 0.03);
  }
  choir(stage, { at, seconds: 0.95, level: level * 1.5, voices: 36, vowel: OH, low: 135, high: 265, hall: 0.55, ragged: 0.07, close: true, fall: 0.8 });
}

/** A crowd's roar: shaped noise that never sits still, with voices in it. `shape` is loudness over time. */
function roar(stage: Stage, shape: Points, level: number, voices = 24): void {
  const { ctx, random } = stage;
  const begin = shape[0][0];
  const end = shape[shape.length - 1][0];
  const bus = ctx.createGain();
  lines(bus.gain, shape);
  bus.connect(out(stage, level, level * 0.5));
  for (const [frequency, q, loud] of [[430, 0.9, 0.75], [880, 1, 0.8], [1500, 1.1, 0.5], [2900, 1, 0.24]] as const) {
    const flutter = ctx.createGain();
    const wobble: Array<[number, number]> = [];
    for (let t = begin; t < end; t += 0.07 + random() * 0.09) wobble.push([t, loud * (0.72 + random() * 0.56)]);
    lines(flutter.gain, wobble);
    noiseSource(stage, begin, end - begin).connect(filterTo(ctx, "bandpass", frequency, q, flutter));
    flutter.connect(bus);
  }
  // People in it: "ahh"s and "ohh"s starting and ending all through.
  for (const [vowel, share] of [[AH, 0.6], [OH, 0.4]] as const) {
    const throat = ctx.createGain();
    for (const [frequency, q, loud] of vowel) throat.connect(filter(ctx, "bandpass", frequency, q * 0.8)).connect(gainTo(ctx, loud * 0.9, bus));
    for (let i = 0; i < voices * share; i++) {
      const from = begin + random() * (end - begin) * 0.75;
      const long = 0.5 + random() * 1;
      const until = Math.min(end, from + long);
      const pitch = 170 * Math.pow(2.6, random());
      const singer = ctx.createOscillator();
      singer.type = "sawtooth";
      lines(singer.frequency, [[from, pitch * 0.85], [from + 0.15, pitch * 1.08], [from + (until - from) * 0.6, pitch * (1 + random() * 0.05)], [until, pitch * 0.78]]);
      const gain = ctx.createGain();
      const loud = 0.1 + random() * 0.16;
      lines(gain.gain, [[from, 0], [from + 0.12, loud], [from + (until - from) * 0.6, loud], [until, 0]]);
      singer.connect(gain).connect(panTo(ctx, random() * 1.6 - 0.8, throat));
      singer.start(from);
      singer.stop(until);
    }
  }
}

/**
 * A long war horn: air first, then a low note that bends up into place, a
 * lip's rattle that settles, and a tone that opens and brightens as it's
 * blown harder.
 */
function warHorn(stage: Stage, at: number, seconds: number, note: number, level: number): void {
  const { ctx, random } = stage;
  const end = at + seconds;
  const swell: Points = [
    [at, 0], [at + 0.12, 0.14], [at + 0.45, 0.36], [at + seconds * 0.35, 0.5], [at + seconds * 0.72, 1],
    [end - 0.3, 0.9], [end, 0],
  ];
  const bore = ctx.createGain();
  lines(bore.gain, swell);
  // Lip rattle: strong at first, nearly gone once the note speaks.
  const rattle = ctx.createGain();
  rattle.gain.value = 1;
  const lip = ctx.createOscillator();
  lip.type = "triangle";
  lines(lip.frequency, [[at, 17], [at + 0.9, 27], [end, 24]]);
  const lipDepth = ctx.createGain();
  lines(lipDepth.gain, [[at, 0.5], [at + 0.8, 0.22], [at + 1.4, 0.07], [end - 0.5, 0.08], [end, 0.4]]);
  lip.connect(lipDepth).connect(rattle.gain);
  lip.start(at);
  lip.stop(end);

  const drive = ctx.createWaveShaper();
  drive.curve = softCurve(1.8);
  const tone = filter(ctx, "lowpass", 300, 0.9);
  lines(tone.frequency, [[at, 240], [at + 0.5, 520], [at + seconds * 0.4, 1100], [at + seconds * 0.74, 3800], [end - 0.25, 2600], [end, 420]]);
  // The horn's own body, shifting as the bell fills.
  const body = filter(ctx, "peaking", 330, 1.3, 9);
  lines(body.frequency, [[at, 260], [at + seconds * 0.7, 410], [end, 330]]);
  const bell = filter(ctx, "peaking", 780, 1.4, 9);
  lines(bell.frequency, [[at, 620], [at + seconds * 0.7, 980], [end, 700]]);
  bore.connect(rattle).connect(drive).connect(filter(ctx, "lowshelf", 170, 0.7, -6)).connect(body).connect(bell).connect(tone).connect(out(stage, 0.6 * level, 0.62 * level));

  // The pitch: from well under, up into the note, a slow lean, a sag at the end.
  const wander: Array<[number, number]> = [];
  for (let t = 0; t < seconds; t += 0.11) {
    const rise = 0.77 + 0.23 * (1 - Math.pow(1 - Math.min(1, t / 0.95), 2.4));
    const lean = 1 + 0.012 * Math.sin(Math.max(0, t - 1) * 2 * Math.PI * 1.1) * Math.min(1, Math.max(0, t - 1));
    const sag = t > seconds - 0.35 ? 1 - 0.14 * ((t - seconds + 0.35) / 0.35) : 1;
    wander.push([at + t, rise * lean * sag * (0.996 + random() * 0.008)]);
  }
  for (const [ratio, wave, loud, cents] of [
    [1, "sawtooth", 0.5, 0], [1, "sawtooth", 0.2, -8], [1, "sawtooth", 0.17, 11], [1, "square", 0.1, 3],
    [0.5, "triangle", 0.12, 0], [2, "sawtooth", 0.16, -5], [3, "sawtooth", 0.05, 4],
  ] as const) {
    const reed = ctx.createOscillator();
    reed.type = wave;
    reed.detune.value = cents;
    lines(reed.frequency, wander.map(([t, bend]) => [t, note * ratio * bend]));
    reed.connect(gainTo(ctx, loud, bore));
    reed.start(at);
    reed.stop(end);
  }
  // Air: all of the attack, then only a rasp on top.
  const air = ctx.createGain();
  lines(air.gain, [[at, 0], [at + 0.05, 0.5], [at + 0.4, 0.2], [at + seconds * 0.7, 0.14], [end - 0.15, 0.16], [end, 0]]);
  noiseSource(stage, at, seconds).connect(filterTo(ctx, "bandpass", 900, 0.8, air));
  air.connect(out(stage, 0.5 * level, 0.4 * level));
}

/**
 * Wolves: a low start that breaks upward, a long cry that wavers and slowly
 * sinks, a sigh down at the end; two more answer, lower and higher, each on
 * its own path.
 */
function howl(stage: Stage, at: number, seconds: number, level: number): void {
  const { ctx, random } = stage;
  for (const [late, tune, loud, pan, long, slow] of [[0, 1, 1, -0.15, 1, 1], [0.38, 0.74, 0.5, 0.6, 0.8, 1.5], [0.62, 1.17, 0.3, -0.7, 0.66, 0.8]] as const) {
    const begin = at + late;
    const last = seconds * long;
    const end = begin + last;
    const top = 560 * tune;
    const curve: Array<[number, number]> = [];
    const waver = 4.4 + random() * 1.4;
    const phase = random() * 6;
    for (let t = 0; t <= last; t += 0.025) {
      const through = t / last;
      // Up in a curve with a small break in the throat, over the top, then down slowly and then quickly.
      const up = Math.min(1, t / (0.42 * slow));
      let pitch = 0.46 + 0.6 * Math.pow(Math.sin((up * Math.PI) / 2), 1.6) + (up > 0.45 ? 0.03 : -0.02);
      pitch -= 0.17 * Math.pow(Math.max(0, through - 0.25) / 0.75, 1.3) + 0.42 * Math.pow(Math.max(0, through - 0.74) / 0.26, 1.5);
      pitch *= 1 + 0.02 * Math.min(1, through * 2.5) * Math.sin(phase + t * 2 * Math.PI * waver) + 0.012 * Math.sin(phase + t * 9);
      curve.push([begin + t, top * pitch * (0.997 + random() * 0.006)]);
    }
    const bus = ctx.createGain();
    const strength: Array<[number, number]> = [[begin, 0]];
    for (let t = 0.06; t < last; t += 0.06) {
      const through = t / last;
      strength.push([begin + t, Math.min(1, t / (0.4 * slow)) * Math.pow(Math.max(0, 1 - through), 0.6) * (0.82 + 0.18 * Math.sin(phase + t * 2 * Math.PI * waver + 1)) * (0.93 + random() * 0.14)]);
    }
    strength.push([end, 0]);
    lines(bus.gain, strength);
    // A muzzle that opens from "oo" to "ow" and closes again.
    const throat = filter(ctx, "lowpass", 700, 0.9);
    lines(throat.frequency, [[begin, 500], [begin + 0.45 * slow, 2600 * tune], [begin + last * 0.6, 1700 * tune], [end, 500]]);
    const mouth = filter(ctx, "peaking", 1000, 1.2, 6);
    lines(mouth.frequency, [[begin, 600], [begin + 0.5 * slow, 1250 * tune], [end, 650]]);
    bus.connect(mouth).connect(throat).connect(panTo(ctx, pan, out(stage, 0.5 * level * loud, 0.8 * level * loud)));
    for (const [ratio, share] of [[1, 0.62], [2, 0.24], [3, 0.09], [4, 0.04]] as const) {
      const voice = ctx.createOscillator();
      lines(voice.frequency, curve.map(([t, pitch]) => [t, pitch * ratio]));
      voice.connect(gainTo(ctx, share, bus));
      voice.start(begin);
      voice.stop(end);
    }
    noiseSource(stage, begin, last).connect(filterTo(ctx, "bandpass", top * 2, 1.2, gainTo(ctx, 0.09, bus)));
  }
}

/** A brass section over an arena organ on the same notes. */
function hornSection(stage: Stage, at: number, seconds: number, notes: readonly number[], level: number, bright = 1): void {
  const { ctx } = stage;
  const end = at + seconds;
  const bus = out(stage, 0.55 * level, 0.28 * level);
  const brass = ctx.createGain();
  // A held chord dies away; a short one is cut off clean.
  const release = seconds > 0.45 ? seconds * 0.6 : 0.05;
  lines(brass.gain, [[at, 0], [at + 0.018, 1], [Math.min(at + 0.09, end - 0.03), 0.8], [Math.max(at + 0.1, end - release), 0.72], [end, 0]]);
  const tone = filter(ctx, "lowpass", 900, 1);
  lines(tone.frequency, [[at, 700], [at + 0.045, 4200 * bright], [Math.max(at + 0.12, end - 0.04), 2300 * bright], [end, 900]]);
  brass.connect(tone).connect(bus);
  const organ = ctx.createGain();
  lines(organ.gain, [[at, 0], [at + 0.008, 1], [Math.max(at + 0.02, end - (release > 0.05 ? release : 0.02)), 1], [end, 0]]);
  organ.connect(bus);
  const share = 1 / Math.sqrt(notes.length);
  notes.forEach((note, index) => {
    for (const cents of [-9, 0, 8]) {
      const reed = ctx.createOscillator();
      reed.type = "sawtooth";
      reed.detune.setValueAtTime(cents - 70, at);
      reed.detune.linearRampToValueAtTime(cents, at + 0.045);
      reed.frequency.value = note;
      reed.connect(gainTo(ctx, 0.17 * share, panTo(ctx, (index % 2 ? 0.35 : -0.35) + cents * 0.03, brass)));
      reed.start(at);
      reed.stop(end);
    }
    // Drawbars: the note, its octave, its twelfth and two octaves.
    for (const [ratio, loud] of [[0.5, 0.11], [1, 0.15], [2, 0.09], [3, 0.055], [4, 0.04]] as const) {
      const pipe = ctx.createOscillator();
      pipe.frequency.value = note * ratio;
      pipe.connect(gainTo(ctx, loud * share, organ));
      pipe.start(at);
      pipe.stop(end);
    }
  });
}

function bass(stage: Stage, at: number, seconds: number, note: number, level: number): void {
  const { ctx } = stage;
  const gain = ctx.createGain();
  lines(gain.gain, [[at, 0], [at + 0.008, 1], [at + seconds * 0.7, 0.7], [at + seconds, 0]]);
  const tone = filter(ctx, "lowpass", 900, 2);
  lines(tone.frequency, [[at, 1500], [at + 0.12, 620]]);
  const drive = ctx.createWaveShaper();
  drive.curve = softCurve(2);
  gain.connect(tone).connect(drive).connect(out(stage, 0.45 * level, 0));
  for (const [ratio, wave, loud] of [[1, "sawtooth", 0.5], [2, "square", 0.22]] as const) {
    const string = ctx.createOscillator();
    string.type = wave;
    string.frequency.value = note * ratio;
    string.connect(gainTo(ctx, loud, gain));
    string.start(at);
    string.stop(at + seconds);
  }
}

/** The end-of-game horn on the wall: a harsh, flat cluster. */
function buzzer(stage: Stage, at: number, seconds: number, level: number): void {
  const { ctx } = stage;
  const gain = ctx.createGain();
  lines(gain.gain, [[at, 0], [at + 0.012, 1], [at + seconds - 0.03, 1], [at + seconds, 0]]);
  const drive = ctx.createWaveShaper();
  drive.curve = softCurve(2.5);
  gain.connect(drive).connect(filter(ctx, "peaking", 1100, 1, 5)).connect(filter(ctx, "lowpass", 3800, 0.7)).connect(out(stage, 0.4 * level, 0.35 * level));
  for (const [note, wave] of [[196, "sawtooth"], [247.5, "square"], [311, "sawtooth"], [394, "sawtooth"]] as const) {
    const reed = ctx.createOscillator();
    reed.type = wave;
    reed.frequency.value = note;
    reed.connect(gainTo(ctx, 0.17, gain));
    reed.start(at);
    reed.stop(at + seconds);
  }
}

// ── The cues ────────────────────────────────────────────────────────────────

const D2 = 73.42, F2 = 87.31, G2 = 98, A2 = 110, C3 = 130.81;
const A3 = 220, D4 = 293.66, F4 = 349.23, G4 = 392, A4 = 440, C5 = 523.25, D5 = 587.33, F5 = 698.46, A5 = 880;

/** The basketball groove's beat (about 118 a minute). */
const BEAT = 0.508;
const STEP = BEAT / 4;

/** One bar: kicks and stomps that push, claps with a snare on two and four. */
function grooveBar(stage: Stage, at: number, hands: AudioBuffer, level: number): void {
  for (const [step, loud] of [[0, 1], [3, 0.7], [8, 1], [10, 0.85], [15, 0.55]] as const) kick(stage, at + step * STEP, loud * level);
  for (const step of [0, 6, 8]) stomp(stage, at + step * STEP, 0.55 * level);
  for (const step of [4, 12]) {
    clap(stage, hands, at + step * STEP, 1.5 * level, 0.35, 0.35);
    snare(stage, at + step * STEP, 0.7 * level);
  }
  for (let step = 2; step < 16; step += 4) burst(stage, out(stage, 0.14 * level, 0.03 * level), at + step * STEP, "highpass", 7000, 0.7, 0.8, 0.04);
}

/** Our own riff, in sixteenths: [step, length, notes]. */
const RIFF: ReadonlyArray<readonly [number, number, readonly number[]]> = [
  [0, 2.6, [D4, A4]], [3, 1.6, [F4, C5]], [6, 1.7, [G4, D5]], [8, 2.6, [F4, C5]], [11, 0.9, [D4, A4]], [13, 1, [C5, G4]], [14, 1.8, [D4, A4]],
];
const BASS: ReadonlyArray<readonly [number, number, number]> = [[0, 2.6, D2], [3, 1.6, F2], [6, 1.7, G2], [8, 2.6, F2], [11, 1, D2], [13, 1, C3], [14, 1.8, D2]];

function riff(stage: Stage, at: number, level: number, until = 16): void {
  for (const [step, length, notes] of RIFF) if (step < until) hornSection(stage, at + step * STEP, length * STEP, notes, level);
  for (const [step, length, note] of BASS) if (step < until) bass(stage, at + step * STEP, length * STEP, note, level);
}

function bigHit(stage: Stage, at: number, seconds: number, hands: AudioBuffer, level: number): void {
  kick(stage, at, level);
  warDrums(stage, at, 0.75 * level, 0.4, 0.8);
  clap(stage, hands, at, 1.8 * level, 0.5);
  hornSection(stage, at, seconds, [D4, A4, D5, F5, A5], 1.25 * level, 1.2);
  bass(stage, at, Math.min(0.7, seconds), D2, 0.8 * level);
}

interface Recipe { seed: number; hall: HallShape; level: number; ceiling?: number; build: (stage: Stage) => void }

const RECIPES: Record<GameSoundCue, Recipe> = {
  "viking-open": {
    seed: 11, hall: { seconds: 2.8, dark: 1.3, wet: 0.75 }, level: 1,
    build: stage => {
      warHorn(stage, 0.02, 3.95, A2, 1.1);
      warDrums(stage, 4.02, 1.3, 1, 1.15);
      warDrums(stage, 4.62, 1.55, 1.2, 1.4);
    },
  },
  "viking-skol-beat": {
    // A little lower on top: a spoken "Skol!" is added over the clap.
    seed: 23, hall: { seconds: 2.5, dark: 1.2, wet: 0.6 }, level: 1.2, ceiling: 0.7,
    build: stage => {
      const hands = clapCrowd(stage, 340, 0.075);
      const at = SKOL_CLAP_AT_MS / 1000;
      warDrums(stage, 0.02, 1.2, 0.2, 0.75);
      warDrums(stage, 0.47, 1.35, 0.2, 0.75);
      clap(stage, hands, at - 0.012, 5, 1.3, 0.4);
      skolShout(stage, at + 0.03, 0.35);
      roar(stage, [[at - 0.1, 0], [at + 0.2, 0.6], [at + 0.8, 0.8], [2.95, 0]], 0.28, 12);
    },
  },
  "viking-close": {
    seed: 37, hall: { seconds: 2.3, dark: 1.5, wet: 0.65 }, level: 1,
    build: stage => {
      const hands = clapCrowd(stage, 260, 0.06);
      // Drum and clap in turn, each gap shorter than the last, into one big hit.
      const finish = 4.35;
      let at = 0.02;
      let gap = 0.44;
      for (let i = 0; at < finish - 0.09; i++) {
        const push = 0.62 + 0.18 * (at / finish);
        if (i % 2 === 0) warDrums(stage, at, push, 0.22, 0.6);
        else {
          clap(stage, hands, at, 2.2 * push, 0.4, 0.45);
          if (gap < 0.2) warDrums(stage, at, 0.55 * push, 0.15, 0.4);
        }
        at += gap;
        gap = Math.max(0.115, gap * 0.9);
      }
      roar(stage, [[0.4, 0], [2.4, 0.3], [finish - 0.05, 0.6], [finish + 0.35, 1.3], [5.6, 1.15], [6.35, 0]], 1, 44);
      warHorn(stage, 2.05, 3.1, A2, 0.62);
      warDrums(stage, finish, 2, 1, 1.3);
      clap(stage, hands, finish, 5, 0.7, 0.4);
      skolShout(stage, finish + 0.03, 0.55);
    },
  },
  "basketball-open": {
    seed: 41, hall: { seconds: 1.7, dark: 1.8, wet: 0.5 }, level: 1,
    build: stage => {
      const hands = clapCrowd(stage, 160, 0.045);
      const go = 0.86;
      const hit = go + 6 * BEAT;
      roar(stage, [[0, 0.1], [0.75, 1.5], [1.1, 0.5], [hit - 0.4, 0.5], [hit + 0.2, 1], [5.1, 0.8], [5.95, 0]], 0.62, 30);
      stomp(stage, go - 2 * STEP, 0.7);
      kick(stage, go - STEP, 0.7);
      grooveBar(stage, go, hands, 1);
      riff(stage, go, 0.95);
      // Half a bar of answer, then the hit.
      const answer = go + 4 * BEAT;
      kick(stage, answer, 1);
      stomp(stage, answer, 0.6);
      hornSection(stage, answer, 2.6 * STEP, [D4, A4, D5], 1);
      bass(stage, answer, 2.6 * STEP, D2, 1);
      hornSection(stage, answer + 3 * STEP, 1.4 * STEP, [F4, C5, F5], 1);
      bass(stage, answer + 3 * STEP, 1.4 * STEP, F2, 1);
      for (const step of [4, 5, 6, 7]) snare(stage, answer + step * STEP, 0.5 + 0.1 * (step - 4));
      clap(stage, hands, answer + 4 * STEP, 1.4, 0.4, 0.35);
      bigHit(stage, hit, 1.1, hands, 1);
      howl(stage, hit + 0.12, 1.85, 1.15);
    },
  },
  "basketball-sting": {
    seed: 53, hall: { seconds: 1.1, dark: 2.2, wet: 0.5 }, level: 1.15,
    build: stage => {
      const hands = clapCrowd(stage, 160, 0.045);
      kick(stage, 0.02, 0.9);
      hornSection(stage, 0.02, 0.1, [G4, C5], 0.95);
      snare(stage, 0.02 + STEP, 0.6);
      hornSection(stage, 0.02 + STEP, 0.1, [A3, F4, C5], 0.95);
      bigHit(stage, 0.02 + 2 * STEP, 1.1, hands, 1);
      roar(stage, [[0.15, 0], [0.42, 1], [0.9, 0.8], [1.45, 0]], 0.7, 14);
    },
  },
  "basketball-close": {
    seed: 67, hall: { seconds: 1.9, dark: 1.7, wet: 0.55 }, level: 1,
    build: stage => {
      const hands = clapCrowd(stage, 200, 0.05);
      const go = 0.03;
      const hit = go + 4 * BEAT;
      roar(stage, [[0, 0.25], [1.6, 0.5], [hit + 0.2, 0.9], [4.3, 0.9], [5.4, 1.2], [6.35, 0]], 0.72, 46);
      grooveBar(stage, go, hands, 1);
      riff(stage, go, 0.95);
      bigHit(stage, hit, 1, hands, 1);
      howl(stage, hit + 0.15, 1.95, 1.1);
      // The crowd claps the clock out, faster, then the horn on the wall.
      for (const [beat, loud] of [[2, 0.6], [3, 0.65], [4, 0.7], [4.5, 0.7], [5, 0.75], [5.5, 0.8]] as const) {
        stomp(stage, hit + beat * BEAT, loud * 0.9);
        clap(stage, hands, hit + beat * BEAT, 2.2 * loud, 0.4, 0.4);
      }
      const last = hit + 6 * BEAT - 0.35;
      buzzer(stage, last, 0.95, 1.25);
    },
  },
  // The family news (lib/kioskNewsShow.ts): our own little tune over a ticking desk clock, about half a game's level.
  "news-open": {
    seed: 71, hall: { seconds: 1.1, dark: 2.4, wet: 0.35 }, level: 0.55, ceiling: 0.5,
    build: stage => {
      const beat = 0.23;
      for (let tick = 0; tick < 8; tick++) burst(stage, out(stage, 0.3, 0.05), 0.02 + tick * beat, "highpass", 5200, 0.8, tick % 2 ? 0.5 : 0.9, 0.035);
      for (const [step, length, notes] of [[0, 0.8, [D4, A4]], [1, 0.8, [G4]], [2, 0.8, [A4]], [4, 0.8, [F4, C5]], [5, 0.8, [D5]]] as const) hornSection(stage, 0.02 + step * beat, length * beat, notes, 0.8, 0.8);
      bass(stage, 0.02, beat * 2, D2, 0.6);
      bass(stage, 0.02 + 4 * beat, beat * 2, F2, 0.6);
      snare(stage, 0.02 + 7 * beat, 0.35);
      hornSection(stage, 0.02 + 8 * beat, 0.7, [G4, C5, D5], 1, 0.9);
      bass(stage, 0.02 + 8 * beat, 0.6, G2, 0.7);
    },
  },
  "news-close": {
    seed: 73, hall: { seconds: 1.1, dark: 2.4, wet: 0.35 }, level: 0.55, ceiling: 0.5,
    build: stage => {
      const beat = 0.21;
      for (let tick = 0; tick < 5; tick++) burst(stage, out(stage, 0.3, 0.05), 0.02 + tick * beat, "highpass", 5200, 0.8, tick % 2 ? 0.5 : 0.9, 0.035);
      for (const [step, notes] of [[0, [D5]], [1, [C5]], [2, [A4]], [3, [G4]]] as const) hornSection(stage, 0.02 + step * beat, 0.8 * beat, notes, 0.8, 0.8);
      hornSection(stage, 0.02 + 5 * beat, 0.7, [D4, A4, D5], 1, 0.9);
      bass(stage, 0.02 + 5 * beat, 0.6, D2, 0.7);
    },
  },
  "crowd-bed": {
    seed: 79, hall: { seconds: 1.6, dark: 2.5, wet: 0.7 }, level: 0.24,
    build: stage => {
      const { ctx, random } = stage;
      const end = 8 + LOOP_OVERLAP_S;
      const far = filter(ctx, "lowpass", 1900, 0.6);
      far.connect(out(stage, 0.5, 0.6));
      for (const [frequency, q, loud] of [[330, 0.8, 0.2], [700, 0.9, 0.12], [1300, 1, 0.04]] as const) {
        noiseSource(stage, 0, end).connect(filterTo(ctx, "bandpass", frequency, q, gainTo(ctx, loud, far)));
      }
      // Talk too far off to make out: voices that go syllable by syllable.
      for (let person = 0; person < 20; person++) {
        const voice = ctx.createOscillator();
        voice.type = "sawtooth";
        const pitch = 105 * Math.pow(2.2, random());
        const talk = ctx.createGain();
        const level: Array<[number, number]> = [[0, 0]];
        const tune: Array<[number, number]> = [[0, pitch]];
        for (let t = random() * 0.3; t < end - 0.2; t += 0.16 + random() * 0.14) {
          level.push([t + 0.05, random() < 0.25 ? 0 : 0.12 + random() * 0.3], [t + 0.13, 0.03]);
          tune.push([t + 0.06, pitch * (0.88 + random() * 0.3)]);
        }
        lines(talk.gain, level);
        lines(voice.frequency, tune);
        voice.connect(talk);
        for (const base of [380 + random() * 380, 950 + random() * 900]) {
          talk.connect(filter(ctx, "bandpass", base, 4)).connect(panTo(ctx, random() * 1.8 - 0.9, far));
        }
        voice.start(0);
        voice.stop(end);
      }
    },
  },
};
