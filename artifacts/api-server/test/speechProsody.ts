// Objective numbers for how a spoken line sounds, to compare Homie's styles
// (test/voice-style-live.test.ts): pitch (F0, by YIN), loudness (RMS),
// brightness (vocal effort), speaking rate and pauses. Plain math on mono
// PCM, no dependencies; test:speech-prosody checks it on made-up signals.

export interface Prosody {
  /** From the first to the last sound of speech. */
  seconds: number;
  /** Words in the line over `seconds`. */
  wordsPerSecond: number;
  /** Words over the time spent talking (`seconds` less the pauses). */
  articulationRate: number;
  /** Median pitch of the voiced frames. */
  f0MedianHz: number | null;
  /** Pitch range: 5th to 95th percentile, in semitones. */
  f0SpanSemitones: number | null;
  /** How much the pitch moves: standard deviation, in semitones. */
  f0SdSemitones: number | null;
  /** Share of speech frames with a pitch. */
  voicedShare: number;
  /** Loudness of the speech (energy over the frames with speech), dBFS. */
  rmsDb: number;
  /** The loud moments: 95th percentile of 10 ms frames, dBFS. */
  peakDb: number;
  /** How much the loudness moves between frames with speech (dB). */
  loudnessSdDb: number;
  /** High-frequency share of the speech's energy (pre-emphasized over plain, dB): higher means more vocal effort. */
  brightnessDb: number;
  /** Silent gaps of 150 ms or more inside the line. */
  pauses: number;
  pauseMs: number;
  longestPauseMs: number;
}

const HOP_S = 0.01;
const MIN_PAUSE_FRAMES = 15;

/** 16-bit little-endian PCM (a WAV's data, or what the Realtime API sends) as floats. */
export function pcm16ToFloat(pcm: Buffer): Float32Array {
  const out = new Float32Array(Math.floor(pcm.length / 2));
  for (let i = 0; i < out.length; i++) out[i] = pcm.readInt16LE(i * 2) / 32768;
  return out;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return NaN;
  const at = (sorted.length - 1) * p;
  const low = Math.floor(at);
  const high = Math.ceil(at);
  return sorted[low] + (sorted[high] - sorted[low]) * (at - low);
}

function mean(values: number[]): number {
  return values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);
}

function sd(values: number[]): number {
  const m = mean(values);
  return Math.sqrt(mean(values.map(value => (value - m) ** 2)));
}

const dB = (power: number) => 10 * Math.log10(power + 1e-12);

/**
 * Pitch per 10 ms frame by YIN (de Cheveigné & Kawahara, 2002): the
 * cumulative mean normalized difference, the first dip under `threshold`,
 * refined by a parabola. Null where there's no clear period.
 */
export function pitchTrack(x: Float32Array, rate: number, minHz = 65, maxHz = 550, threshold = 0.15): Array<number | null> {
  const hop = Math.round(rate * HOP_S);
  const window = Math.round(rate * 0.025);
  const tauMin = Math.max(2, Math.floor(rate / maxHz));
  const tauMax = Math.ceil(rate / minHz);
  const frames = Math.floor(x.length / hop);
  const out: Array<number | null> = new Array(frames).fill(null);
  const d = new Float64Array(tauMax + 2);
  for (let f = 0; f < frames; f++) {
    // Centered on the frame, like the loudness frames.
    const start = f * hop + Math.floor(hop / 2) - Math.floor((window + tauMax) / 2);
    if (start < 0 || start + window + tauMax + 1 >= x.length) continue;
    for (let tau = 1; tau <= tauMax + 1; tau++) {
      let sum = 0;
      for (let j = 0; j < window; j++) {
        const diff = x[start + j] - x[start + j + tau];
        sum += diff * diff;
      }
      d[tau] = sum;
    }
    // Cumulative mean normalized difference, in place.
    let running = 0;
    const cmnd = new Float64Array(tauMax + 2);
    cmnd[0] = 1;
    for (let tau = 1; tau <= tauMax + 1; tau++) {
      running += d[tau];
      cmnd[tau] = running > 0 ? (d[tau] * tau) / running : 1;
    }
    let chosen = -1;
    for (let tau = tauMin; tau <= tauMax; tau++) {
      if (cmnd[tau] < threshold) {
        while (tau + 1 <= tauMax && cmnd[tau + 1] < cmnd[tau]) tau++;
        chosen = tau;
        break;
      }
    }
    if (chosen < 0) continue;
    const a = cmnd[chosen - 1], b = cmnd[chosen], c = cmnd[chosen + 1];
    const bend = a - 2 * b + c;
    const shift = bend > 0 ? (a - c) / (2 * bend) : 0;
    const period = chosen + Math.max(-1, Math.min(1, shift));
    out[f] = rate / period;
  }
  return out;
}

/** Each 10 ms frame's loudness (dBFS), for plain and pre-emphasized sound. */
function frameLevels(x: Float32Array, rate: number): { level: number[]; bright: number[] } {
  const hop = Math.round(rate * HOP_S);
  const level: number[] = [];
  const bright: number[] = [];
  for (let start = 0; start + hop <= x.length; start += hop) {
    let power = 0;
    let high = 0;
    for (let i = start; i < start + hop; i++) {
      power += x[i] * x[i];
      const emphasized = x[i] - 0.95 * (i > 0 ? x[i - 1] : 0);
      high += emphasized * emphasized;
    }
    level.push(dB(power / hop));
    bright.push(dB(high / hop));
  }
  return { level, bright };
}

/** How a line sounds, from its audio and how many words it has. */
export function prosody(x: Float32Array, rate: number, words: number): Prosody {
  const { level, bright } = frameLevels(x, rate);
  const sorted = [...level].sort((a, b) => a - b);
  // Speech: within 35 dB of the line's loud moments (TTS pauses are near silence).
  const floor = Math.max(-65, percentile(sorted, 0.95) - 35);
  const active = level.map(value => value >= floor);
  const first = active.indexOf(true);
  const last = active.lastIndexOf(true);
  if (first < 0) {
    return { seconds: 0, wordsPerSecond: 0, articulationRate: 0, f0MedianHz: null, f0SpanSemitones: null, f0SdSemitones: null, voicedShare: 0, rmsDb: -120, peakDb: -120, loudnessSdDb: 0, brightnessDb: 0, pauses: 0, pauseMs: 0, longestPauseMs: 0 };
  }
  // Pauses: quiet runs inside the line, 150 ms or longer (shorter ones are the stops inside words).
  const gaps: number[] = [];
  let run = 0;
  for (let f = first; f <= last; f++) {
    if (!active[f]) { run++; continue; }
    if (run >= MIN_PAUSE_FRAMES) gaps.push(run);
    run = 0;
  }
  const seconds = (last - first + 1) * HOP_S;
  const pauseSeconds = gaps.reduce((sum, frames) => sum + frames, 0) * HOP_S;

  const speechFrames: number[] = [];
  for (let f = first; f <= last; f++) if (active[f]) speechFrames.push(f);
  const powers = speechFrames.map(f => 10 ** (level[f] / 10));
  const brightPowers = speechFrames.map(f => 10 ** (bright[f] / 10));
  const levels = speechFrames.map(f => level[f]).sort((a, b) => a - b);

  // Pitch on the speech frames only; a 5-frame median drops single-frame octave slips.
  const track = pitchTrack(x, rate);
  const voiced: number[] = [];
  for (const f of speechFrames) {
    const near = [-2, -1, 0, 1, 2].map(k => track[f + k]).filter((v): v is number => typeof v === "number");
    if (track[f] == null || near.length < 3) continue;
    near.sort((a, b) => a - b);
    const median = near[Math.floor(near.length / 2)];
    if (Math.abs(12 * Math.log2(track[f]! / median)) > 3) continue;
    voiced.push(track[f]!);
  }
  let f0MedianHz: number | null = null;
  let f0SpanSemitones: number | null = null;
  let f0SdSemitones: number | null = null;
  if (voiced.length >= 10) {
    const hz = [...voiced].sort((a, b) => a - b);
    f0MedianHz = percentile(hz, 0.5);
    const semitones = voiced.map(value => 12 * Math.log2(value / f0MedianHz!)).sort((a, b) => a - b);
    f0SpanSemitones = percentile(semitones, 0.95) - percentile(semitones, 0.05);
    f0SdSemitones = sd(semitones);
  }
  return {
    seconds,
    wordsPerSecond: words / seconds,
    articulationRate: words / Math.max(0.01, seconds - pauseSeconds),
    f0MedianHz,
    f0SpanSemitones,
    f0SdSemitones,
    voicedShare: voiced.length / Math.max(1, speechFrames.length),
    rmsDb: dB(mean(powers)),
    peakDb: percentile(levels, 0.95),
    loudnessSdDb: sd(levels),
    brightnessDb: dB(mean(brightPowers)) - dB(mean(powers)),
    pauses: gaps.length,
    pauseMs: Math.round(pauseSeconds * 1000),
    longestPauseMs: Math.round(Math.max(0, ...gaps) * HOP_S * 1000),
  };
}

/** Words as the line is written (the same text in every style, so only the ratios matter). */
export function wordCount(text: string): number {
  return text.split(/\s+/).filter(word => /[\p{L}\p{N}]/u.test(word)).length;
}
