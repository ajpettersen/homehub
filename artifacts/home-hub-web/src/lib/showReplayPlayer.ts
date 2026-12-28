import { gameHypeMix, kioskAudioContext, renderClaps } from "./kioskAudio";
import { GAME_SOUND_MS, renderGameSound, type GameSoundCue } from "./kioskGameSounds";
import { CLIP_RATE, cutClips, placeClips, replayLength, type ShowReplay } from "./showReplay";

// Plays a saved show's sound (lib/showReplay.ts) through the same mix as the
// kitchen's: every clip and cue is placed on the audio clock at once, so the
// timing is the day's own; pausing or moving stops them all and places the
// rest again.

export interface ReplayPlayer {
  length: number;
  playing(): boolean;
  /** Where it is, in ms. */
  at(): number;
  /** Call it in a tap: a phone only lets sound start there. */
  play(): Promise<void>;
  pause(): void;
  move(at: number): void;
  /** How loud the voices are now, for the mouths. */
  level(): number | null;
  close(): void;
}

const isCue = (name: string): name is GameSoundCue => Object.hasOwn(GAME_SOUND_MS, name);

export async function openReplay(show: ShowReplay, file: ArrayBuffer): Promise<ReplayPlayer> {
  const ctx = kioskAudioContext();
  if (!ctx) throw new Error("no sound here");
  // On an iPhone, sound like a video's: the ring switch doesn't silence it.
  const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
  try { if (session) session.type = "playback"; } catch { /* an older Safari */ }
  const clips = cutClips(new Uint8Array(file), show.clips).map(samples => {
    if (!samples) return null;
    const buffer = ctx.createBuffer(1, samples.length, CLIP_RATE);
    buffer.copyToChannel(samples, 0);
    return buffer;
  });
  // The drums, horns and claps are made here, one at a time, as on the wall screen. One that can't be is left out.
  const cues = new Map<string, AudioBuffer | null>();
  for (const { name } of show.cues) {
    if (cues.has(name)) continue;
    cues.set(name, await (name === "claps" ? renderClaps(ctx.sampleRate) : isCue(name) ? renderGameSound(name, ctx.sampleRate) : Promise.resolve(null)).catch(() => null));
  }
  const placed = placeClips(show);
  const length = replayLength(show);
  const meter = ctx.createAnalyser();
  meter.fftSize = 1024;
  meter.connect(gameHypeMix(ctx));
  const samples = new Float32Array(meter.fftSize);

  let from = 0;
  /** The audio clock when `from` sounded, while playing. */
  let began: number | null = null;
  let going = new Set<AudioBufferSourceNode>();
  const at = () => Math.min(length, began === null ? from : Math.max(from, from + (ctx.currentTime - began) * 1000));

  const place = (buffer: AudioBuffer, startMs: number, lengthMs: number, into: AudioNode, loop = false) => {
    if (startMs + lengthMs <= from) return;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = loop;
    source.connect(into);
    const skipped = Math.max(0, from - startMs) / 1000;
    const when = began! + Math.max(0, startMs - from) / 1000;
    source.start(when, loop ? skipped % buffer.duration : skipped);
    if (loop) source.stop(when + lengthMs / 1000 - skipped);
    going.add(source);
    source.onended = () => going.delete(source);
  };
  const quiet = () => {
    const old = going;
    going = new Set();
    for (const source of old) { source.onended = null; try { source.stop(); } catch { /* over */ } source.disconnect(); }
  };
  const start = () => {
    quiet();
    began = ctx.currentTime + 0.06;
    for (const { clip, at: when, ms } of placed) { const buffer = clips[clip]; if (buffer) place(buffer, when, ms, meter); }
    for (const cue of show.cues) {
      const buffer = cues.get(cue.name);
      if (buffer) place(buffer, cue.at, cue.name === "crowd-bed" ? cue.ms : buffer.duration * 1000, gameHypeMix(ctx), cue.name === "crowd-bed");
    }
  };
  return {
    length,
    playing: () => began !== null,
    at,
    async play() {
      if (began !== null) return;
      await ctx.resume();
      if (from >= length) from = 0;
      start();
    },
    pause() {
      if (began === null) return;
      from = at();
      began = null;
      quiet();
    },
    move(to) {
      from = Math.max(0, Math.min(length, to));
      if (began !== null) start();
    },
    level() {
      if (began === null) return null;
      meter.getFloatTimeDomainData(samples);
      let sum = 0;
      for (const sample of samples) sum += sample * sample;
      return Math.sqrt(sum / samples.length);
    },
    close() {
      began = null;
      quiet();
      meter.disconnect();
    },
  };
}
