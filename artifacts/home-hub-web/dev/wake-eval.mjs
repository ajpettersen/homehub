// How often the wall screen's wake listener hears the name, and how often it
// wakes by mistake: runs public/kiosk-wake/worker.js in Node (no browser, no
// microphone) over clips made with macOS `say`, as fast as it can.
//
//   node dev/wake-eval.mjs <public/kiosk-wake dir> <configs.json> [name]
//
// configs.json: [{ "label": "s5", "lines": ["▁HE Y ▁HO M I E :1 #0.16 @HEY_HOMIE", …] }, …]
// (the lines are what the server sends: wakeKeywordLine(name, sensitivity).split("\n")).
// name defaults to "Hey Homie"; clips are cached in dev/.wake-eval-clips/.
//
// Each clip is "<name>, what time is it?" in 15 voices × 3 speeds, five ways:
//   clean      close, normal level
//   quiet      a tenth of that (across the room)
//   far        quiet, muffled, with room echo
//   tv         over three people talking at once (speech 6 dB louder)
//   far+music  far, over a simple beat (6 dB)
// plus a quiet room hum under everything (pure digital silence made the model
// worse, and no room is silent). False wakes: ~10 minutes of TV-like lines
// (some with "home", "homie", "hey honey") in 9 voices, alone and over music.
// Many `say` voices are robotic novelty voices that the model hears badly, so
// use the numbers to compare settings, not as the real hit rate.
import fs from "node:fs"; import vm from "node:vm"; import path from "node:path"; import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";

const dir = path.resolve(process.argv[2]);
const configs = JSON.parse(fs.readFileSync(process.argv[3], "utf8"));
const NAME = process.argv[4] ?? "Hey Homie";
const CLIPS = path.join(path.dirname(new URL(import.meta.url).pathname), ".wake-eval-clips");
fs.mkdirSync(CLIPS, { recursive: true });
// The microphone's rate. 16000 skips the worker's resampling; the tablet's
// AudioContext runs at 48000 (WAKE_EVAL_RATE=48000), so test that path too.
const R = Number(process.env.WAKE_EVAL_RATE ?? 16000);
// WAKE_EVAL_LOUD_MUSIC=1 adds speech over music as loud as the voice (close and
// far), and false wakes over the TV lines with music as loud as them too.
const LOUD_MUSIC = process.env.WAKE_EVAL_LOUD_MUSIC === "1";
// WAKE_EVAL_FAR=1 adds the kitchen case: across the room with the microphone
// half covered by a frame (very quiet, duller still), alone and with a
// kitchen running behind it (fan hum, clatter), at levels the browser's own
// gain control may or may not have brought up.
const VERY_FAR = process.env.WAKE_EVAL_FAR === "1";
// WAKE_EVAL_KIDS=1 tests children instead of adults: natural voices raised
// 4, 6 and 7 semitones (which also raises the formants and speeds speech up,
// as children's voices are), plus the Junior voice as is, close, quiet, far
// and shouted ("Homie!" with the level driven into clipping).
const KIDS = process.env.WAKE_EVAL_KIDS === "1";
// WAKE_EVAL_SPEAKERS=real keeps only the natural-sounding voices.
const REAL_ONLY = process.env.WAKE_EVAL_SPEAKERS === "real";

// ---- the real worker, in Node ----
globalThis.require = createRequire(import.meta.url); globalThis.module = { exports: {} };
globalThis.__dirname = dir; globalThis.__filename = dir + "/x.js";
for (const k of ["readFileSync", "openSync", "existsSync", "statSync"]) { const o = fs[k]; fs[k] = (p, ...a) => o(typeof p === "string" && p.startsWith("file://") ? new URL(p).pathname : p, ...a); }
globalThis.self = globalThis; globalThis.location = { href: "file://" + dir + "/worker.js", search: "" };
let onMsg = () => {};
globalThis.postMessage = m => onMsg(m);
globalThis.importScripts = (...urls) => { for (const u of urls) vm.runInThisContext(fs.readFileSync(new URL(u).pathname, "utf8"), { filename: u }); };
vm.runInThisContext(fs.readFileSync(path.join(dir, "worker.js"), "utf8"));
async function setKeywords(text) {
  const ready = new Promise((res, rej) => { onMsg = m => { if (m.type === "ready") res(); if (m.type === "error") rej(new Error(m.message)); }; });
  // WAKE_EVAL_LIFT / WAKE_EVAL_PATHS: the quiet-speech lift (1 = off) and search width, as the eager setting sends them.
  self.onmessage({ data: { type: "keywords", keywords: text, lift: Number(process.env.WAKE_EVAL_LIFT ?? 1), paths: Number(process.env.WAKE_EVAL_PATHS ?? 8) } });
  await ready;
}
/** Seconds into the clip of each wake. A fresh stream per clip, so one clip can't change the next. */
let busyMs = 0, heardSeconds = 0;
function wakes(samples) {
  const at = []; let pos = 0;
  const started = performance.now(); heardSeconds += samples.length / R;
  vm.runInThisContext("stream.free(); stream = spotter.createStream(); liftLevel = 0; liftGain = 1;");
  onMsg = m => { if (m.type === "wake") at.push(pos / R); };
  const size = R / 50; // 20 ms pieces, as capture.js sends
  for (let off = 0; off < samples.length; off += size) {
    pos = Math.min(samples.length, off + size);
    self.onmessage({ data: { type: "audio", samples: samples.slice(off, pos), rate: R, at: 0 } });
  }
  busyMs += performance.now() - started;
  return at;
}

// ---- audio ----
function say(voice, rate, text) {
  const f = path.join(CLIPS, `${voice}-${rate}-${R === 16000 ? "" : `${R}-`}${text.replace(/\W+/g, "_").slice(0, 60)}.wav`);
  if (!fs.existsSync(f)) execFileSync("say", ["-v", voice, "-r", String(rate), "-o", f, `--data-format=LEI16@${R}`, text]);
  const b = fs.readFileSync(f); let at = 12;
  while (at < b.length) { // chunks may come before "data" (say writes JUNK/FLLR)
    const id = b.toString("ascii", at, at + 4), l = b.readUInt32LE(at + 4);
    if (id === "data") { const out = new Float32Array(l / 2); for (let i = 0; i < out.length; i++) out[i] = b.readInt16LE(at + 8 + i * 2) / 32768; return out; }
    at += 8 + l + (l % 2);
  }
  throw new Error(`no audio in ${f}`);
}
let seed = 7; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const rms = a => Math.sqrt(a.reduce((s, x) => s + x * x, 0) / Math.max(1, a.length));
const peakTo = (a, p) => { let m = 0; for (const x of a) m = Math.max(m, Math.abs(x)); return a.map(x => x * p / (m || 1)); };
const pad = (a, before, after) => { const out = new Float32Array(Math.round((before + after) * R) + a.length); out.set(a, Math.round(before * R)); return out; };
function far(a) { // dull, far away, with room echo
  const taps = Array.from({ length: 120 }, (_, i) => [Math.floor(200 + rnd() * 0.35 * R), (rnd() - 0.5) * 0.5 * Math.exp(-i / 40)]);
  const out = new Float32Array(a.length + Math.round(0.4 * R)); let lp = 0;
  for (let i = 0; i < a.length; i++) { lp = lp * 0.6 + a[i] * 0.4; out[i] += lp; for (const [d, g] of taps) out[i + d] += lp * g; }
  return out;
}
function mix(a, b, snrDb) { // b looped under a, a snrDb louder (a's speech only)
  const k = rms(a.filter(x => Math.abs(x) > 0.01)) / (rms(b) || 1) / Math.pow(10, snrDb / 20);
  return a.map((x, i) => x + b[i % b.length] * k);
}
function music(seconds) {
  const n = Math.round(seconds * R), out = new Float32Array(n), chords = [[220, 277, 330], [196, 247, 294], [175, 220, 262], [196, 247, 294]];
  for (let i = 0; i < n; i++) {
    const t = i / R, beat = t % 0.5; let v = 0;
    for (const f of chords[Math.floor(t / 0.5) % 4]) v += Math.sin(2 * Math.PI * f * t) + 0.3 * Math.sin(4 * Math.PI * f * t);
    v += (rnd() - 0.5) * 3 * Math.exp(-beat * 30) + Math.sin(2 * Math.PI * 55 * t) * 2 * Math.exp(-beat * 12);
    out[i] = v * 0.05;
  }
  return out;
}
let hum = 0;
const roomTone = a => a.map(x => { hum = hum * 0.97 + (rnd() - 0.5) * 0.03; return x + hum * 0.018; });

const TV = [
  "Coming up after the break, we'll look at the weather for the weekend and what it means for your plans.",
  "He said he'd be home by six, but honestly, you know how that goes with traffic on the highway.",
  "Hey, how are you doing? It's been a while. Come on in, make yourself at home.",
  "The homeowners say the renovation took two years, and the whole family pitched in to help.",
  "Oh me, oh my, look at the time. We should get going if we want to catch the start of the game.",
  "Hold me closer, the song goes, and the crowd sings along every single time.",
  "Homework comes first, then you can watch one more episode before bed.",
  "A homie of mine told me about this place, and the tacos are honestly the best in town.",
  "Hey honey, did you remember to pick up the milk on the way home?",
  "In today's episode, we talk with a chef about simple weeknight dinners for busy families.",
  "Hey everyone, welcome back to the show. Today we have a really special guest with us.",
  "The home team scored twice in the final minutes to take the lead and win the championship.",
];
const ALL_VOICES = ["Samantha", "Daniel", "Karen", "Fred", "Ralph", "Kathy", "Reed", "Sandy", "Shelley", "Eddy", "Flo", "Grandma", "Grandpa", "Junior", "Rocko"];
const VOICES = REAL_ONLY ? ["Samantha", "Daniel", "Karen", "Reed", "Sandy", "Shelley", "Eddy", "Flo", "Grandma", "Grandpa"] : ALL_VOICES;
const RATES = [150, 185, 220];

const tv = TV.map((line, i) => say(ALL_VOICES[(i * 5) % ALL_VOICES.length], 180, line));
const babble = (() => { const out = new Float32Array(Math.max(...tv.map(t => t.length))); for (let i = 0; i < 3; i++) tv[i * 3].forEach((x, j) => { out[j] += x; }); return out; })();
const song = music(8);
// A kitchen: fan hum and the odd clatter.
const kitchen = (() => { const n = 6 * R, out = new Float32Array(n); let lp = 0;
  for (let i = 0; i < n; i++) { lp = lp * 0.95 + (rnd() - 0.5) * 0.05; const t = i / R; out[i] = lp * 2 + Math.sin(2 * Math.PI * 120 * t) * 0.01 + (rnd() < 0.0004 ? (rnd() - 0.5) * 0.6 : 0); }
  return out; })();
/** Faster and higher by `factor` (1.26 ≈ 4 semitones): pitch and formants together, like a smaller voice. */
function childlike(a, factor) {
  const out = new Float32Array(Math.floor(a.length / factor));
  for (let i = 0; i < out.length; i++) { const t = i * factor, j = Math.floor(t), f = t - j; out[i] = a[j] * (1 - f) + (a[j + 1] ?? 0) * f; }
  return out;
}
const shout = a => { const p = peakTo(a, 1); return p.map(x => Math.tanh(x * 3) * 0.9); };
const trials = [];
if (KIDS) for (const v of ["Samantha", "Karen", "Shelley", "Flo", "Sandy", "Junior"]) for (const factor of v === "Junior" ? [1] : [1.26, 1.41, 1.5]) for (const r of [185, 220]) {
  // WAKE_EVAL_KIDS_BY=shift labels results by how far the voice was raised instead of by condition.
  const tag = process.env.WAKE_EVAL_KIDS_BY === "shift" ? (factor === 1 ? "junior" : `+${Math.round(12 * Math.log2(factor))}st`) : null;
  const base = pad(childlike(say(v, r, `${NAME}, what time is it?`), factor), 1.2, 0.8);
  const shouted = pad(childlike(say(v, r, `${NAME}! What time is it?`), factor), 1.2, 0.8);
  trials.push({ cond: tag ?? "kid", a: peakTo(base, 0.5) });
  trials.push({ cond: tag ?? "kid-quiet", a: peakTo(base, 0.05) });
  trials.push({ cond: tag ?? "kid-far", a: peakTo(far(base), 0.12) });
  trials.push({ cond: tag ?? "kid-shout", a: peakTo(shout(shouted), 0.6) });
  if (LOUD_MUSIC) trials.push({ cond: tag ?? "kid-music0", a: mix(peakTo(base, 0.3), song, 0) });
  if (VERY_FAR) trials.push({ cond: tag ?? "kid-vfar", a: peakTo(far(far(base)), 0.03) });
}
if (!KIDS) for (const v of VOICES) for (const r of RATES) {
  const base = pad(say(v, r, `${NAME}, what time is it?`), 1.2, 0.8);
  trials.push({ cond: "clean", a: peakTo(base, 0.5) });
  trials.push({ cond: "quiet", a: peakTo(base, 0.05) });
  trials.push({ cond: "far", a: peakTo(far(base), 0.12) });
  trials.push({ cond: "tv", a: mix(peakTo(base, 0.4), babble, 6) });
  trials.push({ cond: "far+music", a: mix(peakTo(far(base), 0.12), song, 6) });
  if (LOUD_MUSIC) {
    // Speakers in the same room as the tablet (echo cancellation only removes the tablet's own sound).
    trials.push({ cond: "music0", a: mix(peakTo(base, 0.3), song, 0) });
    trials.push({ cond: "far+music0", a: mix(peakTo(far(base), 0.12), song, 0) });
  }
  if (VERY_FAR) {
    const covered = far(far(base));
    trials.push({ cond: "vfar", a: peakTo(covered, 0.03) });
    trials.push({ cond: "vfar+kitchen", a: mix(peakTo(covered, 0.04), kitchen, 3) });
  }
}
const parts = [];
for (const v of VOICES.slice(0, 9)) for (const line of TV) parts.push(peakTo(say(v, 175, line), 0.4), new Float32Array(R * 0.3));
const fx = new Float32Array(parts.reduce((s, p) => s + p.length, 0)); { let o = 0; for (const p of parts) { fx.set(p, o); o += p.length; } }
const fxMusic = mix(fx, song, 8);
const fxLoud = LOUD_MUSIC ? mix(fx, song, 0) : null;
const minutes = (fx.length * (LOUD_MUSIC ? 3 : 2) / R / 60).toFixed(1);

for (const cfg of configs) {
  await setKeywords(cfg.lines.join("\n"));
  busyMs = 0; heardSeconds = 0;
  const by = {}; let hits = 0;
  for (const t of trials) {
    const ok = wakes(roomTone(t.a)).length > 0;
    by[t.cond] = by[t.cond] ?? [0, 0]; by[t.cond][0] += ok ? 1 : 0; by[t.cond][1]++; hits += ok ? 1 : 0;
  }
  const falses = wakes(roomTone(fx)).length + wakes(roomTone(fxMusic)).length + (fxLoud ? wakes(roomTone(fxLoud)).length : 0);
  console.log(`${cfg.label.padEnd(36)} heard ${hits}/${trials.length}  ` + Object.entries(by).map(([k, [h, n]]) => `${k} ${h}/${n}`).join("  ") + `  | false wakes ${falses} in ${minutes} min  | load ${(busyMs / 10 / heardSeconds).toFixed(1)}% of a core`);
}
process.exit(0);
