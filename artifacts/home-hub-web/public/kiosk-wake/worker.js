// HomeHub wall screen: on-device wake-word listening (sherpa-onnx keyword
// spotting, compiled to WebAssembly; see NOTICE.md). Audio comes in from the
// page, is checked for the wake name here, and is then thrown away. The only
// thing this ever reports is "heard it" (with, when voices are taught, an
// opaque key for whose voice it most likely was) and timing figures.
// Next to the keyword spotter, taught voices (voices.js: a parent recorded a
// family member saying the name in Settings) are a second way to hear it.
/* global importScripts, createKws */
"use strict";

const TARGET_RATE = 16000;
const BASE = new URL(".", self.location.href).href;
let spotter = null;
let stream = null;
let runtimeReady = false;
let wantedKeywords = null;
let busyMs = 0;
let audioMs = 0;
let statsAt = Date.now();
// Chunks straight from the audio thread: whether the page says to skip them, and how evenly they arrive.
let paused = false;
let lastArrival = 0;
let gapMax = 0;
// Lifting quiet speech (across the room, a microphone half behind a frame):
// up to `maxLift` times louder, aiming for LIFT_TARGET while someone talks.
// 1 = off. Sent with the keywords ("eager" turns it on).
let maxLift = 1;
// The spotter's search width (see build). 8 unless the server sends another (the eager setting).
let paths = 8;
const LIFT_TARGET = 0.03;
let liftLevel = 0;
let liftGain = 1;

self.Module = {
  locateFile: path => BASE + path,
  print: () => {},
  printErr: () => {},
  onRuntimeInitialized() {
    runtimeReady = true;
    self.postMessage({ type: "loaded" });
    if (wantedKeywords) build(wantedKeywords);
  },
};

// voices.js with the page's ?v=…, so it's never an older copy than this file.
importScripts(BASE + "voices.js" + self.location.search, BASE + "sherpa-onnx-kws.js", BASE + "sherpa-onnx-wasm-kws-main.js");
/* global HomeHubVoices */
// The taught voices' matcher (none until the page sends some).
let voices = null;
// The page turns taught voices' wakes off for a while after a few that came to nothing
// (lib/kioskWakeBurst.ts). They still say whose voice a wake by the keyword spotter was.
let voicesOff = false;

function buildVoices(people, keys) {
  try {
    const listener = new HomeHubVoices.Listener(people, HomeHubVoices.SLACK, keys);
    listener.mayWake = !voicesOff;
    voices = listener.size ? listener : null;
  } catch (err) {
    voices = null;
  }
}

function free() {
  if (stream) stream.free();
  if (spotter) spotter.free();
  stream = null;
  spotter = null;
}

function build(keywords) {
  free();
  try {
    const bytes = new TextEncoder().encode(keywords).length;
    spotter = createKws(self.Module, {
      featConfig: { samplingRate: TARGET_RATE, featureDim: 80 },
      modelConfig: {
        transducer: {
          encoder: "./encoder-epoch-12-avg-2-chunk-16-left-64.onnx",
          decoder: "./decoder-epoch-12-avg-2-chunk-16-left-64.onnx",
          joiner: "./joiner-epoch-12-avg-2-chunk-16-left-64.onnx",
        },
        tokens: "./tokens.txt",
        provider: "cpu",
        modelType: "",
        numThreads: 1,
        debug: 0,
        modelingUnit: "",
        bpeVocab: "",
      },
      // 8, not 4: on 48 kHz clips with loud music (dev/wake-eval.mjs,
      // WAKE_EVAL_LOUD_MUSIC=1) it heard 99 of 315 against 80, across the room
      // over music 6 of 45 against 1, with no false wakes and the same load.
      // 10 or more started waking on TV lines, so only the eager setting asks for more.
      maxActivePaths: paths,
      numTrailingBlanks: 1,
      keywordsScore: 1.0,
      keywordsThreshold: 0.25,
      keywords: "",
      keywordsBuf: keywords,
      keywordsBufSize: bytes,
    });
    stream = spotter.createStream();
    // Building takes a second or more; don't count that wait as the page starving the listener.
    lastArrival = 0;
    gapMax = 0;
    self.postMessage({ type: "ready" });
  } catch (err) {
    free();
    self.postMessage({ type: "error", message: "Couldn't start the wake-word listener." });
  }
}

// Down to 16 kHz. The microphone usually runs at 48 kHz (44.1 on some
// devices). Sound above 8 kHz has to be filtered out first, or it folds back
// into the speech band as noise (plain linear resampling did that), and the
// position between pieces is carried over so 20 ms pieces join up smoothly.
const LOWPASS_HZ = 7200;
let rs = null;

function resampler(rate) {
  const ratio = rate / TARGET_RATE;
  const half = Math.ceil(8 * ratio);
  const taps = new Float32Array(2 * half + 1);
  const fc = LOWPASS_HZ / rate;
  let sum = 0;
  for (let i = 0; i < taps.length; i++) {
    const n = i - half;
    const sinc = n === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * n) / (Math.PI * n);
    const blackman = 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / (taps.length - 1)) + 0.08 * Math.cos((4 * Math.PI * i) / (taps.length - 1));
    taps[i] = sinc * blackman;
    sum += taps[i];
  }
  for (let i = 0; i < taps.length; i++) taps[i] /= sum;
  return { rate, ratio, taps, history: new Float32Array(taps.length - 1), phase: 0, last: 0 };
}

function resample(samples, rate) {
  if (rate === TARGET_RATE) return samples;
  if (!rs || rs.rate !== rate) rs = resampler(rate);
  const { taps, history, ratio } = rs;
  const n = samples.length;
  const joined = new Float32Array(history.length + n);
  joined.set(history);
  joined.set(samples, history.length);
  const filtered = new Float32Array(n);
  for (let j = 0; j < n; j++) {
    let acc = 0;
    for (let k = 0; k < taps.length; k++) acc += taps[k] * joined[j + k];
    filtered[j] = acc;
  }
  rs.history = joined.slice(n);
  // Positions in `filtered`; -1 is the last filtered sample of the piece before.
  const out = new Float32Array(Math.ceil((n - rs.phase) / ratio) + 1);
  let count = 0;
  let t = rs.phase;
  while (t < n - 1) {
    const i = Math.floor(t);
    const a = i < 0 ? rs.last : filtered[i];
    out[count++] = a + (filtered[i + 1] - a) * (t - i);
    t += ratio;
  }
  rs.phase = t - n;
  rs.last = filtered[n - 1];
  return out.subarray(0, count);
}

/**
 * Quiet-speech lift: follows the loudest recent level (fast up, about 3 s to
 * halve) and raises quiet audio towards LIFT_TARGET, never more than
 * maxLift and never above full scale. Loud speech passes unchanged, so the
 * close-up hearing measured without it stays the same.
 */
function lift(chunk) {
  if (maxLift <= 1 || chunk.length === 0) return chunk;
  let sum = 0;
  for (let i = 0; i < chunk.length; i++) sum += chunk[i] * chunk[i];
  const level = Math.sqrt(sum / chunk.length);
  liftLevel = level > liftLevel ? level : Math.max(level, liftLevel * 0.995);
  const wanted = Math.min(maxLift, Math.max(1, LIFT_TARGET / Math.max(liftLevel, 1e-5)));
  // Down at once when sound gets louder (never over-lifts the start of a word), up in gentle steps.
  liftGain = wanted < liftGain ? wanted : liftGain + (wanted - liftGain) * 0.1;
  if (liftGain <= 1.001) return chunk;
  const out = new Float32Array(chunk.length);
  for (let i = 0; i < chunk.length; i++) out[i] = Math.max(-1, Math.min(1, chunk[i] * liftGain));
  return out;
}

function listen(samples, rate, at, arrived) {
  if (!spotter || !stream) return;
  const started = performance.now();
  const plain = resample(samples, rate);
  const chunk = lift(plain);
  stream.acceptWaveform(TARGET_RATE, chunk);
  let heard = false;
  let via = "name";
  // "stop" (the STOP_1 label; a wake label never has a digit) is a second thing it listens for; the page uses it only while a timer rings.
  let stopHeard = false;
  while (spotter.isReady(stream)) {
    spotter.decode(stream);
    const result = spotter.getResult(stream);
    if (result && result.keyword) {
      if (String(result.keyword).trim().toUpperCase() === "STOP_1") stopHeard = true;
      else heard = true;
      spotter.reset(stream);
    }
  }
  // Taught voices hear the sound as it came (no lift: they compare shapes, not loudness).
  // On a wake, they also guess whose voice said the name (voices.js guess()):
  // only an opaque key and "sure", passed to the page with the wake.
  let guess = null;
  const voiceWoke = voices ? voices.push(plain) : false;
  if (voiceWoke && !heard) {
    heard = true;
    via = "voice";
    guess = voices.heard;
    spotter.reset(stream);
  } else if (voiceWoke) {
    // Both heard it at once: the listener has already guessed (and started over).
    guess = voices.heard;
  } else if (heard && voices) {
    guess = voices.guess();
    voices.reset();
  }
  if (voices && heard) voices.lastGuess = guess;
  busyMs += performance.now() - started;
  audioMs += (chunk.length / TARGET_RATE) * 1000;
  // `at`: when the page got the chunk that finished the name, so the page can tell how far behind listening runs.
  // `lagMs` (direct chunks): how long that chunk waited here before the name was heard.
  // `speaker`: whose taught voice it most likely was, only when the server gave that person a key.
  const speaker = guess && guess.key ? { key: guess.key, sure: guess.sure === true } : undefined;
  // `voiceFit`: how close the taught voices came (three ratios, voices.js guess().fit), for the server log only.
  const voiceFit = guess && guess.fit ? { best: guess.fit.best, first: guess.fit.first, margin: guess.fit.margin } : undefined;
  if (heard) self.postMessage({ type: "wake", via, at, lagMs: arrived === undefined ? undefined : performance.now() - arrived, speaker, voiceFit });
  else if (stopHeard) self.postMessage({ type: "stop" });
  if (Date.now() - statsAt > 30000 && audioMs > 0) {
    // Share of real time spent listening (0.05 = 5% of one CPU core), and the
    // longest wait between two chunks from the audio thread (20 ms is on time).
    self.postMessage({ type: "stats", load: busyMs / audioMs, gapMs: gapMax });
    busyMs = 0;
    audioMs = 0;
    gapMax = 0;
    statsAt = Date.now();
  }
}

// Chunks straight from the audio thread (capture.js), not through the page.
// The page says when to skip them (Talk, the PIN pad, a chime…).
function direct(port, rate) {
  port.onmessage = event => {
    const arrived = performance.now();
    if (lastArrival) gapMax = Math.max(gapMax, arrived - lastArrival);
    lastArrival = arrived;
    if (!paused) listen(event.data, rate, undefined, arrived);
  };
}

self.onmessage = event => {
  const message = event.data || {};
  if (message.type === "keywords") {
    wantedKeywords = message.keywords;
    paths = Number.isInteger(message.paths) && message.paths >= 4 && message.paths <= 32 ? message.paths : 8;
    maxLift = typeof message.lift === "number" && message.lift >= 1 && message.lift <= 16 ? message.lift : 1;
    voicesOff = message.voicesOff === true;
    buildVoices(Array.isArray(message.voices) ? message.voices : null, Array.isArray(message.voiceKeys) ? message.voiceKeys : null);
    if (runtimeReady) build(wantedKeywords);
  } else if (message.type === "audio") {
    listen(message.samples, message.rate, message.at);
  } else if (message.type === "reset") {
    if (spotter && stream) spotter.reset(stream);
    if (voices) voices.reset();
  } else if (message.type === "listener" && message.port) {
    direct(message.port, message.rate);
  } else if (message.type === "voices") {
    voicesOff = message.off === true;
    if (voices) voices.mayWake = !voicesOff;
  } else if (message.type === "pause") {
    // Coming back from a pause starts the name afresh, as "reset" does.
    if (paused && !message.paused && spotter && stream) spotter.reset(stream);
    if (paused && !message.paused && voices) voices.reset();
    paused = Boolean(message.paused);
  }
};
