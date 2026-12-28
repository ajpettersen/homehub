// The game hype's sounds (src/lib/kioskGameSounds.ts): every cue renders at
// its length, the player keeps its promises (silent and resolved at once while
// sound is locked, resolved when a cue is over, everything stopped at once on
// stopGameSounds), and no files are involved. How they sound is measured by
// dev/game-sounds-render.mjs in a real browser; here Web Audio is a stand-in.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith("@/")) return next(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, context);
    return next(specifier, context);
  },
});

// --- A stand-in Web Audio ---
class Param {
  constructor() { this.value = 0; this.events = []; this.last = 0; }
  add(kind, value, at) {
    assert.ok(Number.isFinite(value) && Number.isFinite(at) && at >= 0, `${kind} ${value} at ${at}`);
    if (kind === "exponential") assert.ok(value > 0, "an exponential ramp can't reach 0");
    // Points in order: a ramp to a time already passed jumps, which clicks.
    if (kind !== "target") { assert.ok(at >= this.last - 1e-9, `${kind} at ${at} after ${this.last}`); this.last = at; }
    this.events.push({ kind, value, at });
  }
  setValueAtTime(value, at) { this.add("set", value, at); }
  linearRampToValueAtTime(value, at) { this.add("linear", value, at); }
  exponentialRampToValueAtTime(value, at) { this.add("exponential", value, at); }
  setTargetAtTime(value, at) { this.add("target", value, at); }
  cancelScheduledValues() { this.events = []; this.last = 0; }
}
class Node {
  constructor(ctx) {
    this.ctx = ctx;
    for (const name of ["gain", "frequency", "detune", "Q", "pan", "threshold", "knee", "ratio", "attack", "release", "playbackRate"]) this[name] = new Param();
  }
  connect(to) { return to; }
}
class Source extends Node {
  addEventListener(type, handler) { if (type === "ended") this.ended = handler; }
  start(at = 0) {
    assert.ok(at >= 0);
    this.startedAt = at;
    this.ctx.sources?.push(this);
    if (this.ctx.live && !this.loop) this.timer = setTimeout(() => this.ended?.(), this.buffer.duration * 1000);
  }
  stop(at = 0) {
    assert.ok(at >= this.startedAt, "stops after it starts");
    this.stoppedAt = at;
    clearTimeout(this.timer);
  }
}
class FakeBuffer {
  constructor({ numberOfChannels, length, sampleRate }) {
    Object.assign(this, { numberOfChannels, length, sampleRate, duration: length / sampleRate });
    this.data = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
  }
  getChannelData(channel) { return this.data[channel]; }
}
globalThis.AudioBuffer = FakeBuffer;
class Context {
  constructor(sampleRate) { this.sampleRate = sampleRate; this.destination = new Node(this); }
  createBuffer(numberOfChannels, length, sampleRate) { return new FakeBuffer({ numberOfChannels, length, sampleRate }); }
  createBufferSource() { return new Source(this); }
  createOscillator() { return new Source(this); }
}
for (const name of ["Gain", "BiquadFilter", "WaveShaper", "StereoPanner", "Convolver", "DynamicsCompressor", "Analyser"]) {
  Context.prototype[`create${name}`] = function () { return new Node(this); };
}
let renders = 0;
globalThis.OfflineAudioContext = class extends Context {
  constructor(channels, length, sampleRate) { super(sampleRate); this.length = length; this.sources = []; }
  async startRendering() {
    renders++;
    assert.ok(this.sources.length > 5, "a cue is made of many parts");
    assert.ok(Math.max(...this.sources.map(source => source.startedAt)) < this.length / this.sampleRate, "nothing starts after the end");
    const buffer = this.createBuffer(2, this.length, this.sampleRate);
    // Far too loud on purpose: finishing has to bring it down.
    for (const data of buffer.data) for (let i = 0; i < data.length; i++) data[i] = 3 * Math.sin(i / 9) * (i % 4000 < 300 ? 1 : 0.2);
    return buffer;
  }
};
let live;
globalThis.window = globalThis;
globalThis.document = { visibilityState: "visible", addEventListener: () => undefined };
globalThis.location = { search: "" };
globalThis.AudioContext = class extends Context {
  constructor() { super(8_000); this.live = true; this.state = "suspended"; this.sources = []; live = this; this.began = performance.now(); }
  get currentTime() { return (performance.now() - this.began) / 1000; }
  resume() { this.state = "running"; return Promise.resolve(); }
};

const sounds = await import("../src/lib/kioskGameSounds.ts");
const audio = await import("../src/lib/kioskAudio.ts");
const { GAME_SOUND_MS, SKOL_CLAP_AT_MS, playGameSound, prepareGameSounds, renderGameSound, startCrowdBed, stopGameSounds } = sounds;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const settled = async promise => { let done = false; void promise.then(() => { done = true; }); await wait(5); return done; };

const CUES = ["basketball-open", "basketball-sting", "basketball-close", "viking-open", "viking-skol-beat", "viking-close", "news-open", "news-close", "crowd-bed"];
assert.deepEqual(Object.keys(GAME_SOUND_MS).sort(), [...CUES].sort());

// Lengths: openers and closes about 6 s, the sting 1 to 1.5, the skol beat about 3, its clap well inside it.
for (const cue of CUES.filter(name => /open|close/.test(name) && !name.startsWith("news-"))) assert.ok(GAME_SOUND_MS[cue] >= 5_000 && GAME_SOUND_MS[cue] <= 6_500, cue);
assert.ok(GAME_SOUND_MS["basketball-sting"] >= 1_000 && GAME_SOUND_MS["basketball-sting"] <= 1_500);
assert.ok(Math.abs(GAME_SOUND_MS["viking-skol-beat"] - 3_000) <= 300);
// The family news: short, at breakfast.
for (const cue of ["news-open", "news-close"]) assert.ok(GAME_SOUND_MS[cue] >= 2_000 && GAME_SOUND_MS[cue] <= 3_000, cue);
assert.ok(SKOL_CLAP_AT_MS > 1_000 && SKOL_CLAP_AT_MS < 2_000);

// Every cue renders at its length, never over -1 dBFS, and starts and ends on silence.
for (const cue of CUES) {
  const buffer = await renderGameSound(cue, 8_000);
  assert.ok(Math.abs(buffer.duration * 1000 - GAME_SOUND_MS[cue]) < 2, `${cue}: ${buffer.duration}`);
  if (cue === "crowd-bed") continue;
  for (const data of buffer.data) {
    assert.ok(data.reduce((top, x) => Math.max(top, Math.abs(x)), 0) <= Math.pow(10, -1 / 20), `${cue} is too loud`);
    assert.equal(Math.abs(data[0]), 0, `${cue} starts on silence`);
    assert.ok(Math.abs(data[data.length - 1]) < 1e-3, `${cue} ends on silence`);
  }
}

// Sound still locked: silent, over at once, nothing held.
renders = 0;
assert.ok(await settled(playGameSound("viking-open")));
startCrowdBed()();
stopGameSounds();
assert.equal(live.sources.length, 0);
assert.equal(renders, 0);
assert.equal(audio.kioskMakingSound(), false);

// Getting ready works while locked, and makes each cue once.
await Promise.all([prepareGameSounds("basketball"), prepareGameSounds("basketball")]);
assert.equal(renders, 4);
await live.resume();

// A cue plays to its end, and counts as the screen's own sound meanwhile.
{
  const at = performance.now();
  const sting = playGameSound("basketball-sting");
  await wait(50);
  assert.equal(live.sources.length, 1);
  assert.equal(audio.kioskMakingSound(), true);
  assert.equal(audio.kioskChiming(), false, "the wake listener still hears \"stop\"");
  await sting;
  const took = performance.now() - at;
  assert.ok(took >= 1_450 && took < 1_800, `${took} ms`);
  assert.equal(renders, 4, "played from what was prepared");
}

// Stop: everything fades within 50 ms and every promise lets go.
{
  live.sources.length = 0;
  startCrowdBed();
  const open = playGameSound("basketball-open");
  await wait(100);
  const [bed, cue] = live.sources;
  assert.equal(bed.loop, true);
  assert.equal(await settled(open), false);
  const now = live.currentTime;
  stopGameSounds();
  assert.ok(await settled(open), "resolved on stop");
  for (const source of [bed, cue]) assert.ok(source.stoppedAt - now <= 0.05, `${source.stoppedAt - now}`);
  stopGameSounds();
}

// The bed's own stop, twice, is fine.
{
  live.sources.length = 0;
  const stop = startCrowdBed();
  await wait(30);
  stop();
  stop();
  assert.ok(live.sources[0].stoppedAt - live.currentTime < 0.6);
}

// Stopped while still being made: it never starts.
{
  live.sources.length = 0;
  const late = playGameSound("viking-open");
  stopGameSounds();
  await late;
  const stop = startCrowdBed();
  stop();
  await wait(30);
  assert.equal(live.sources.length, 0);
}
await wait(750);
assert.equal(audio.kioskMakingSound(), false, "let go of the screen's sound");

// Synthesized only: nothing fetched, decoded or bundled.
const source = readFileSync(new URL("../src/lib/kioskGameSounds.ts", import.meta.url), "utf8");
assert.doesNotMatch(source, /fetch\(|decodeAudioData|new Audio\(|\.(mp3|wav|ogg|m4a)\b|Math\.random/);

console.log("kiosk game sounds: ok");
process.exit(0);
