// The numbers test:voice-style-live compares Homie's styles with
// (test/speechProsody.ts), checked on made-up sounds whose answers are known.
import assert from "node:assert/strict";
import { pcm16ToFloat, pitchTrack, prosody, wordCount } from "./speechProsody";

const RATE = 24_000;

/** A voice-like tone: a fundamental following `hz(t)` plus a few weaker harmonics. */
function tone(seconds: number, hz: (t: number) => number, amplitude = 0.2): Float32Array {
  const out = new Float32Array(Math.round(seconds * RATE));
  let phase = 0;
  for (let i = 0; i < out.length; i++) {
    phase += (2 * Math.PI * hz(i / RATE)) / RATE;
    out[i] = amplitude * (Math.sin(phase) + 0.5 * Math.sin(2 * phase) + 0.25 * Math.sin(3 * phase)) / 1.75;
  }
  return out;
}

function join(...parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) { out.set(part, at); at += part.length; }
  return out;
}

const silence = (seconds: number) => new Float32Array(Math.round(seconds * RATE));
const near = (actual: number | null, expected: number, within: number, what: string) =>
  assert.ok(actual !== null && Math.abs(actual - expected) <= within, `${what}: ${actual} not within ${within} of ${expected}`);

// A steady 200 Hz voice: that pitch, no range, every frame voiced.
{
  const steady = prosody(join(silence(0.3), tone(1.5, () => 200), silence(0.3)), RATE, 5);
  near(steady.f0MedianHz, 200, 1, "steady pitch");
  near(steady.f0SpanSemitones, 0, 0.2, "steady span");
  assert.ok(steady.voicedShare > 0.9, `voiced ${steady.voicedShare}`);
  near(steady.seconds, 1.5, 0.03, "speech time leaves out the silence around it");
  near(steady.wordsPerSecond, 5 / 1.5, 0.1, "rate");
  assert.equal(steady.pauses, 0);
}

// A glide over one octave (150 → 300 Hz, even in semitones): the middle 90% spans about 10.8 semitones.
{
  const glide = prosody(tone(2, t => 150 * 2 ** (t / 2)), RATE, 4);
  near(glide.f0SpanSemitones, 10.8, 0.5, "octave glide span");
  near(glide.f0SdSemitones, 12 / Math.sqrt(12), 0.3, "octave glide spread");
  near(glide.f0MedianHz, 150 * Math.SQRT2, 6, "octave glide median");
}

// A low and a high voice are told apart, and so are their ranges.
{
  const low = prosody(tone(1, () => 110), RATE, 3);
  const high = prosody(tone(1, () => 330), RATE, 3);
  near(low.f0MedianHz, 110, 1, "low voice");
  near(high.f0MedianHz, 330, 2, "high voice");
}

// Two phrases with a 400 ms gap: one pause of about 400 ms; rate counts the gap, articulation doesn't.
{
  const phrased = prosody(join(tone(1, () => 180), silence(0.4), tone(1, () => 220)), RATE, 6);
  assert.equal(phrased.pauses, 1);
  near(phrased.pauseMs, 400, 20, "pause length");
  near(phrased.longestPauseMs, 400, 20, "longest pause");
  near(phrased.wordsPerSecond, 6 / 2.4, 0.05, "rate over the whole line");
  near(phrased.articulationRate, 6 / 2.0, 0.05, "rate while talking");
  // A 100 ms gap is a stop inside a word, not a pause.
  assert.equal(prosody(join(tone(1, () => 180), silence(0.1), tone(1, () => 180)), RATE, 2).pauses, 0);
}

// Loudness: a sine's RMS is its amplitude over √2, and twice as loud reads 6 dB louder.
{
  const sine = new Float32Array(RATE).map((_, i) => 0.1 * Math.sin((2 * Math.PI * 200 * i) / RATE));
  near(prosody(sine, RATE, 1).rmsDb, 20 * Math.log10(0.1 / Math.SQRT2), 0.1, "sine RMS");
  const quiet = prosody(tone(1, () => 200, 0.1), RATE, 2);
  const loud = prosody(tone(1, () => 200, 0.2), RATE, 2);
  near(loud.rmsDb - quiet.rmsDb, 6.02, 0.05, "twice the amplitude");
  near(loud.peakDb - quiet.peakDb, 6.02, 0.1, "peaks too");
  // Brightness doesn't change with level, only with how much high sound there is.
  near(loud.brightnessDb, quiet.brightnessDb, 0.05, "brightness is level-free");
  assert.ok(prosody(tone(1, () => 400), RATE, 1).brightnessDb > prosody(tone(1, () => 150), RATE, 1).brightnessDb + 3, "a higher sound is brighter");
}

// Silence and noise have no pitch; nothing at all reads as no speech.
{
  assert.equal(prosody(silence(1), RATE, 3).seconds, 0);
  let seed = 1;
  const noise = new Float32Array(RATE).map(() => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.2);
  assert.ok(pitchTrack(noise, RATE).filter(value => value !== null).length < 10, "noise is unvoiced");
}

// 16-bit PCM in, and words as written.
{
  const pcm = Buffer.alloc(4);
  pcm.writeInt16LE(16384, 0);
  pcm.writeInt16LE(-32768, 2);
  assert.deepEqual([...pcm16ToFloat(pcm)], [0.5, -1]);
  assert.equal(wordCount("Timer set for 10 minutes."), 5);
  assert.equal(wordCount("Touchdown, Holden! Ten stars!"), 4);
  assert.equal(wordCount("  — "), 0);
}

console.log("speech prosody tests passed");
