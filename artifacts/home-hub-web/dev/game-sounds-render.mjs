// Renders the game hype's sounds (src/lib/kioskGameSounds.ts) with the real
// module in headless Chrome, writes them as WAVs with a spectrogram each, and
// measures them next to the old claps (kioskAudio's playClaps).
//
//   node dev/game-sounds-render.mjs <output folder>   (from artifacts/home-hub-web)
//
// CHROME=<path> if Chrome isn't in /Applications. Nothing leaves this Mac.
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const folder = path.resolve(process.argv[2] ?? "game-sounds");
mkdirSync(folder, { recursive: true });
const RATE = 48_000;

// ── The page: renders each cue, sends the samples and a picture back ────────

const PAGE = `
import { renderGameSound, playGameSound, startCrowdBed, stopGameSounds, prepareGameSounds, GAME_SOUND_MS } from "@/lib/kioskGameSounds";
import { playClaps, kioskAudioReady, kioskAudioContext } from "@/lib/kioskAudio";
const RATE = ${RATE};
const send = (name, body) => fetch("/" + name, { method: "POST", body });
async function sendBuffer(name, buffer, ms, pageMs = 0) {
  const all = new Float32Array(buffer.length * 2);
  all.set(buffer.getChannelData(0), 0);
  all.set(buffer.getChannelData(buffer.numberOfChannels > 1 ? 1 : 0), buffer.length);
  await send("pcm/" + name + "?ms=" + Math.round(ms) + "&page=" + Math.round(pageMs), all);
}
// How long making a cue holds the page itself (the rest runs on the audio thread).
let held = 0;
const startRendering = OfflineAudioContext.prototype.startRendering;
OfflineAudioContext.prototype.startRendering = function () { held = performance.now(); return startRendering.call(this); };
const wait = ms => new Promise(r => setTimeout(r, ms));
(async () => {
  // The old claps, through the real playClaps on a stand-in context.
  const RealContext = window.AudioContext;
  try {
    // A second copy of kioskAudio isn't needed: the live checks below run last, on the real context.
    const off = new OfflineAudioContext(2, RATE * 1.6, RATE);
    Object.defineProperty(off, "state", { value: "running", configurable: true });
    const old = await import("@/lib/kioskAudio?old");
    window.AudioContext = function () { return off; };
    void old.playClaps();
    window.AudioContext = RealContext;
    delete off.state;
    await sendBuffer("old-claps", await off.startRendering(), 0);
    for (const cue of Object.keys(GAME_SOUND_MS)) {
      const t = performance.now();
      const buffer = await renderGameSound(cue, RATE);
      await sendBuffer(cue, buffer, performance.now() - t, held - t);
    }
    // Live: the contract on a real, running context, listened to through a tap on the output.
    const live = {};
    live.ready = await kioskAudioReady();
    const ctx = kioskAudioContext();
    let t = performance.now();
    await prepareGameSounds("basketball");
    live.prepareMs = Math.round(performance.now() - t);
    const connect = AudioNode.prototype.connect;
    const tap = ctx.createAnalyser();
    tap.fftSize = 256;
    AudioNode.prototype.connect = function (to, ...rest) { if (to === ctx.destination) connect.call(this, tap); return connect.call(this, to, ...rest); };
    const level = () => { const d = new Float32Array(256); tap.getFloatTimeDomainData(d); return Math.max(...d.map(Math.abs)); };
    t = performance.now();
    await playGameSound("basketball-sting");
    live.stingMs = Math.round(performance.now() - t);
    const off2 = startCrowdBed();
    t = performance.now();
    const cue = playGameSound("basketball-open").then(() => Math.round(performance.now() - t));
    await wait(1500);
    live.levelBefore = +level().toFixed(3);
    const at = performance.now();
    stopGameSounds();
    while (level() > 0.0005 && performance.now() - at < 1000) await wait(2);
    live.silentAfterMs = Math.round(performance.now() - at);
    live.resolvedAtMs = await cue;
    off2();
    await send("live", JSON.stringify(live));
  } catch (error) {
    await send("live", JSON.stringify({ error: String(error && error.stack || error) }));
  }
  await send("done", "");
})();
`;

const bundle = await build({
  root, configFile: false, logLevel: "error",
  resolve: { alias: { "@": path.join(root, "src") } },
  plugins: [{
    name: "page",
    resolveId: id => (id === "virtual:page" ? "\0page" : null),
    load: id => (id === "\0page" ? PAGE : null),
  }],
  build: { write: false, minify: false, rollupOptions: { input: "virtual:page", output: { format: "es", inlineDynamicImports: true } } },
});
const code = (Array.isArray(bundle) ? bundle[0] : bundle).output[0].code;

const sounds = new Map();
let live = null;
let finished;
const done = new Promise(resolve => { finished = resolve; });
const server = createServer((request, response) => {
  const url = new URL(request.url, "http://localhost");
  if (request.method === "GET") {
    response.setHeader("content-type", url.pathname === "/page.js" ? "text/javascript" : "text/html");
    response.end(url.pathname === "/page.js" ? code : `<!doctype html><script type="module" src="/page.js"></script>`);
    return;
  }
  const parts = [];
  request.on("data", part => parts.push(part));
  request.on("end", () => {
    const body = Buffer.concat(parts);
    if (url.pathname.startsWith("/pcm/")) {
      const all = new Float32Array(new Uint8Array(body).buffer);
      sounds.set(url.pathname.slice(5), { left: all.slice(0, all.length / 2), right: all.slice(all.length / 2), ms: Number(url.searchParams.get("ms")), page: Number(url.searchParams.get("page")) });
    } else if (url.pathname === "/live") live = JSON.parse(body.toString());
    else if (url.pathname === "/done") finished();
    response.end();
  });
});
await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
const profile = mkdtempSync(path.join(tmpdir(), "game-sounds-"));
const chrome = spawn(process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", [
  "--headless=new", "--mute-audio", "--no-first-run", "--autoplay-policy=no-user-gesture-required", `--user-data-dir=${profile}`,
  `http://127.0.0.1:${server.address().port}/`,
], { stdio: "ignore" });
const late = setTimeout(() => { console.error("Chrome took too long"); chrome.kill(); process.exit(1); }, 120_000);
await done;
clearTimeout(late);
chrome.kill();
server.close();
await new Promise(resolve => setTimeout(resolve, 500));
try { rmSync(profile, { recursive: true, force: true }); } catch { /* Chrome still letting go */ }

// ── Measuring ───────────────────────────────────────────────────────────────

const db = x => (x > 0 ? 20 * Math.log10(x) : -120);
function biquad(data, [b0, b1, b2, a1, a2]) {
  const to = new Float32Array(data.length);
  let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < data.length; i++) {
    const y = b0 * data[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2;
    x2 = x1; x1 = data[i]; y2 = y1; y1 = y; to[i] = y;
  }
  return to;
}
function pass(type, f, q = 0.7071) {
  const w = (2 * Math.PI * f) / RATE, c = Math.cos(w), al = Math.sin(w) / (2 * q), a0 = 1 + al;
  const b = type === "high" ? [(1 + c) / 2, -(1 + c), (1 + c) / 2] : [(1 - c) / 2, 1 - c, (1 - c) / 2];
  return [...b.map(x => x / a0), (-2 * c) / a0, (1 - al) / a0];
}
// BS.1770 at 48 kHz.
const K = [[1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585], [1, -2, 1, -1.99004745483398, 0.99007225036621]];
function loudness({ left, right }) {
  const l = K.reduce(biquad, left), r = K.reduce(biquad, right);
  const size = Math.round(0.4 * RATE), hop = Math.round(0.1 * RATE);
  const powers = [];
  for (let at = 0; at + size <= l.length; at += hop) {
    let sum = 0;
    for (let i = at; i < at + size; i++) sum += l[i] * l[i] + r[i] * r[i];
    powers.push(sum / size);
  }
  const lufs = p => -0.691 + 10 * Math.log10(p || 1e-12);
  const mean = list => list.reduce((a, b) => a + b, 0) / (list.length || 1);
  const loud = powers.filter(p => lufs(p) > -70);
  const gate = lufs(mean(loud)) - 10;
  return { integrated: lufs(mean(loud.filter(p => lufs(p) > gate))), loudest: lufs(Math.max(...powers)) };
}
const rms = data => Math.sqrt(data.reduce((sum, x) => sum + x * x, 0) / data.length);
const peakOf = data => data.reduce((top, x) => Math.max(top, Math.abs(x)), 0);
/** Peak between samples too (4× by windowed sinc, near loud samples only). */
function truePeak(data) {
  let top = peakOf(data);
  const from = top * 0.8;
  for (let i = 16; i < data.length - 16; i++) {
    if (Math.abs(data[i]) < from) continue;
    for (const part of [0.25, 0.5, 0.75]) {
      let sum = 0;
      for (let k = -15; k <= 16; k++) {
        const x = part - k;
        sum += data[i + k] * (Math.sin(Math.PI * x) / (Math.PI * x)) * (0.5 + 0.5 * Math.cos((Math.PI * x) / 17));
      }
      top = Math.max(top, Math.abs(sum));
    }
  }
  return top;
}
function band(data, low, high) { return biquad(biquad(data, pass("high", low)), pass("low", high)); }
function measure(sound) {
  const { left, right } = sound;
  const mono = left.map((x, i) => (x + right[i]) / 2);
  const side = left.map((x, i) => (x - right[i]) / 2);
  const total = rms(mono);
  // A small tablet speaker: little under about 200 Hz.
  const small = data => biquad(biquad(data, pass("high", 200)), pass("high", 200));
  const { integrated, loudest } = loudness(sound);
  return {
    seconds: +(left.length / RATE).toFixed(2),
    truePeakDb: +db(Math.max(truePeak(left), truePeak(right))).toFixed(2),
    lufs: +integrated.toFixed(1),
    loudest400ms: +loudest.toFixed(1),
    onTablet: +loudness({ left: small(left), right: small(right) }).integrated.toFixed(1),
    dc: +(mono.reduce((a, b) => a + b, 0) / mono.length).toExponential(1),
    "<150": +db(rms(band(mono, 20, 150)) / total).toFixed(1),
    "150-600": +db(rms(band(mono, 150, 600)) / total).toFixed(1),
    "600-3k": +db(rms(band(mono, 600, 3000)) / total).toFixed(1),
    ">3k": +db(rms(biquad(mono, pass("high", 3000))) / total).toFixed(1),
    side: +db(rms(side) / total).toFixed(1),
    startEnd: `${db(Math.max(Math.abs(left[0]), Math.abs(right[0]))).toFixed(0)}/${db(peakOf(left.slice(-48))).toFixed(0)}`,
    renderMs: sound.ms,
    pageMs: sound.page,
  };
}

function wav({ left, right }) {
  const out = Buffer.alloc(44 + left.length * 4);
  out.write("RIFF", 0); out.writeUInt32LE(36 + left.length * 4, 4); out.write("WAVEfmt ", 8);
  out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(2, 22); out.writeUInt32LE(RATE, 24);
  out.writeUInt32LE(RATE * 4, 28); out.writeUInt16LE(4, 32); out.writeUInt16LE(16, 34); out.write("data", 36); out.writeUInt32LE(left.length * 4, 40);
  for (let i = 0; i < left.length; i++) {
    out.writeInt16LE(Math.round(Math.max(-1, Math.min(1, left[i])) * 32767), 44 + i * 4);
    out.writeInt16LE(Math.round(Math.max(-1, Math.min(1, right[i])) * 32767), 46 + i * 4);
  }
  return out;
}
function joined(names, gap = 0.12) {
  const quiet = new Float32Array(Math.round(gap * RATE));
  const join = side => {
    const parts = names.flatMap(name => [sounds.get(name)[side], quiet]);
    const all = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0));
    let at = 0;
    for (const part of parts) { all.set(part, at); at += part.length; }
    return all;
  };
  return { left: join("left"), right: join("right") };
}

// ── Spectrograms (PNG): 40 Hz–12 kHz, log; the envelope underneath ──────────

import { deflateSync, crc32 } from "node:zlib";
function png(width, height, pixels) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const head = Buffer.alloc(4), tail = Buffer.alloc(4);
    head.writeUInt32BE(data.length); tail.writeUInt32BE(crc32(body));
    return Buffer.concat([head, body, tail]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) pixels.copy(rows, y * (width * 3 + 1) + 1, y * width * 3, (y + 1) * width * 3);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0))]);
}
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let size = 2; size <= n; size *= 2) {
    for (let k = 0; k < size / 2; k++) {
      const c = Math.cos((-2 * Math.PI * k) / size), s = Math.sin((-2 * Math.PI * k) / size);
      for (let i = k; i < n; i += size) {
        const j = i + size / 2, xr = re[j] * c - im[j] * s, xi = re[j] * s + im[j] * c;
        re[j] = re[i] - xr; im[j] = im[i] - xi; re[i] += xr; im[i] += xi;
      }
    }
  }
}
function picture({ left, right }) {
  const width = 1000, tall = 420, under = 90, size = 4096;
  const pixels = Buffer.alloc(width * (tall + under) * 3, 12);
  const mono = left.map((x, i) => (x + right[i]) / 2);
  const dot = (x, y, r, g, b) => { const p = (y * width + x) * 3; pixels[p] = r; pixels[p + 1] = g; pixels[p + 2] = b; };
  const rowOf = f => Math.round(tall - 1 - (Math.log(f / 40) / Math.log(300)) * (tall - 1));
  for (let x = 0; x < width; x++) {
    const at = Math.floor((x / width) * mono.length);
    const re = new Float64Array(size), im = new Float64Array(size);
    for (let i = 0; i < size; i++) re[i] = (mono[at + i - size / 2] ?? 0) * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size));
    fft(re, im);
    for (let y = 0; y < tall; y++) {
      const f = 40 * Math.pow(300, (tall - 1 - y) / (tall - 1));
      const bin = (f * size) / RATE, low = Math.floor(bin), mix = bin - low;
      const mag = k => Math.hypot(re[k], im[k]) / (size / 4);
      const v = Math.max(0, Math.min(1, (db(mag(low) * (1 - mix) + mag(low + 1) * mix) + 85) / 75));
      dot(x, y, 255 * Math.min(1, v * 1.7), 255 * Math.max(0, v * 1.7 - 0.6), 255 * Math.max(0, Math.sin(v * 3.1) * 0.6));
    }
    const top = peakOf(mono.slice(at, at + Math.ceil(mono.length / width)));
    for (let y = 0; y < top * under; y++) dot(x, tall + under - 1 - y, 120, 200, 255);
  }
  for (const f of [100, 200, 500, 1000, 2000, 5000]) for (let x = 0; x < width; x += 4) dot(x, rowOf(f), 120, 120, 120);
  for (let s = 1; s < mono.length / RATE; s++) for (let y = 0; y < tall + under; y += 3) dot(Math.floor((s * RATE * width) / mono.length), y, 120, 120, 120);
  return png(width, tall + under, pixels);
}

const table = {};
for (const [name, sound] of sounds) {
  writeFileSync(path.join(folder, `${name}.wav`), wav(sound));
  mkdirSync(path.join(folder, "pictures"), { recursive: true });
  writeFileSync(path.join(folder, "pictures", `${name}.png`), picture(sound));
  table[name] = measure(sound);
}
if (sounds.has("viking-close")) {
  writeFileSync(path.join(folder, "skol-chant-full.wav"), wav(joined(["viking-open", ...Array(4).fill("viking-skol-beat"), "viking-close"])));
  writeFileSync(path.join(folder, "wolves-open-and-close.wav"), wav(joined(["basketball-open", "basketball-sting", "basketball-close"], 0.6)));
}
console.table(table);
console.log("live", live);
