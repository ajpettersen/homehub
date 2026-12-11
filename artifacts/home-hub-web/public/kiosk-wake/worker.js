// HomeHub wall screen: on-device wake-word listening (sherpa-onnx keyword
// spotting, compiled to WebAssembly; see NOTICE.md). Audio comes in from the
// page, is checked for the wake name here, and is then thrown away. The only
// thing this ever reports is "heard it" and timing figures.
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

importScripts(BASE + "sherpa-onnx-kws.js", BASE + "sherpa-onnx-wasm-kws-main.js");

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
      maxActivePaths: 4,
      numTrailingBlanks: 1,
      keywordsScore: 1.0,
      keywordsThreshold: 0.25,
      keywords: "",
      keywordsBuf: keywords,
      keywordsBufSize: bytes,
    });
    stream = spotter.createStream();
    self.postMessage({ type: "ready" });
  } catch (err) {
    free();
    self.postMessage({ type: "error", message: "Couldn't start the wake-word listener." });
  }
}

/** Plain linear resampling to 16 kHz, which is all keyword spotting needs. */
function resample(samples, rate) {
  if (rate === TARGET_RATE) return samples;
  const ratio = rate / TARGET_RATE;
  const out = new Float32Array(Math.floor(samples.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const at = i * ratio;
    const left = Math.floor(at);
    const right = Math.min(left + 1, samples.length - 1);
    const frac = at - left;
    out[i] = samples[left] * (1 - frac) + samples[right] * frac;
  }
  return out;
}

function listen(samples, rate, at) {
  if (!spotter || !stream) return;
  const started = performance.now();
  const chunk = resample(samples, rate);
  stream.acceptWaveform(TARGET_RATE, chunk);
  let heard = false;
  while (spotter.isReady(stream)) {
    spotter.decode(stream);
    const result = spotter.getResult(stream);
    if (result && result.keyword) {
      heard = true;
      spotter.reset(stream);
    }
  }
  busyMs += performance.now() - started;
  audioMs += (chunk.length / TARGET_RATE) * 1000;
  // `at`: when the page got the chunk that finished the name, so the page can tell how far behind listening runs.
  if (heard) self.postMessage({ type: "wake", at });
  if (Date.now() - statsAt > 30000 && audioMs > 0) {
    // Share of real time spent listening (0.05 = 5% of one CPU core).
    self.postMessage({ type: "stats", load: busyMs / audioMs });
    busyMs = 0;
    audioMs = 0;
    statsAt = Date.now();
  }
}

self.onmessage = event => {
  const message = event.data || {};
  if (message.type === "keywords") {
    wantedKeywords = message.keywords;
    if (runtimeReady) build(wantedKeywords);
  } else if (message.type === "audio") {
    listen(message.samples, message.rate, message.at);
  } else if (message.type === "reset") {
    if (spotter && stream) spotter.reset(stream);
  }
};
