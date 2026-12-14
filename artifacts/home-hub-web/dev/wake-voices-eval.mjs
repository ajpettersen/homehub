// Does teaching the wall screen a kid's voice help it hear them say the name?
// Runs the real listener (public/kiosk-wake/worker.js, sherpa-onnx in Node)
// and the taught-voice matcher (public/kiosk-wake/voices.js) over clips made
// with macOS `say`, the way dev/wake-eval.mjs does.
//
//   node dev/wake-voices-eval.mjs <public/kiosk-wake dir> [name]
//
// "Kids": natural voices raised 4, 6 and 7 semitones (dev/wake-eval.mjs's
// WAKE_EVAL_KIDS set) plus the Junior voice. Ten are "taught" (Samantha, Karen,
// Shelley at three heights, Junior), six are not (Flo, Sandy), to see that
// teaching one kid doesn't hurt the rest.
// - Taught: 6 recordings of the name alone, as a parent's phone would take
//   them (close, three speeds, the voice nudged ±4% between takes).
// - Tested: "<name>, what time is it?" at two speeds: close, quiet, far,
//   shouted, over loud music, across the kitchen. 192 clips.
// - False wakes: about 10 minutes of TV-like lines (adults, alone and over
//   music) plus the taught kids themselves chattering (sound-alike lines
//   included: "Mommy…", "oh my", "home"), all taught voices listening at once.
// Caveat: `say` repeats itself exactly, so a taught voice matches its own
// later clips better than a real child's would. Compare options with this;
// don't take the absolute numbers as what the kitchen will do.
import fs from "node:fs"; import vm from "node:vm"; import path from "node:path"; import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";

const dir = path.resolve(process.argv[2]);
const NAME = process.argv[3] ?? "Homie";
const CLIPS = path.join(path.dirname(new URL(import.meta.url).pathname), ".wake-eval-clips");
fs.mkdirSync(CLIPS, { recursive: true });
const R = 16000;
const SLACKS = (process.env.SLACKS ?? "1.1,1.2,1.3,1.4").split(",").map(Number);
const LEARN = process.env.LEARN === "1";

// ---- the real worker + matcher, in Node ----
globalThis.require = createRequire(import.meta.url); globalThis.module = { exports: {} };
globalThis.__dirname = dir; globalThis.__filename = dir + "/x.js";
for (const k of ["readFileSync", "openSync", "existsSync", "statSync"]) { const o = fs[k]; fs[k] = (p, ...a) => o(typeof p === "string" && p.startsWith("file://") ? new URL(p).pathname : p, ...a); }
globalThis.self = globalThis; globalThis.location = { href: "file://" + dir + "/worker.js" };
let onMsg = () => {};
globalThis.postMessage = m => onMsg(m);
globalThis.importScripts = (...urls) => { for (const u of urls) vm.runInThisContext(fs.readFileSync(new URL(u).pathname, "utf8"), { filename: u }); };
vm.runInThisContext(fs.readFileSync(path.join(dir, "worker.js"), "utf8"));
vm.runInThisContext(fs.readFileSync(path.join(dir, "voices.js"), "utf8"));
const V = globalThis.HomeHubVoices;
async function setKeywords(lines, eager) {
  const ready = new Promise((res, rej) => { onMsg = m => { if (m.type === "ready") res(); if (m.type === "error") rej(new Error(m.message)); }; });
  self.onmessage({ data: { type: "keywords", keywords: lines.join("\n"), lift: eager ? 3 : 1, paths: eager ? 32 : 8 } });
  await ready;
}
function kwsWakes(samples) {
  let n = 0;
  vm.runInThisContext("stream.free(); stream = spotter.createStream(); liftLevel = 0; liftGain = 1;");
  onMsg = m => { if (m.type === "wake") n++; };
  for (let off = 0; off < samples.length; off += R / 50) self.onmessage({ data: { type: "audio", samples: samples.slice(off, off + R / 50), rate: R, at: 0 } });
  return n;
}
/** Wakes from the taught voices, as the tablet's worker counts them (voices.js Listener). */
function voiceWakes(samples, people, slack) {
  const listener = new V.Listener(people, slack);
  let n = 0;
  for (let off = 0; off < samples.length; off += R / 50) if (listener.push(samples.subarray(off, off + R / 50))) n++;
  return n;
}

// ---- audio (as dev/wake-eval.mjs) ----
function say(voice, rate, text) {
  const f = path.join(CLIPS, `${voice}-${rate}-${text.replace(/\W+/g, "_").slice(0, 60)}.wav`);
  if (!fs.existsSync(f)) execFileSync("say", ["-v", voice, "-r", String(rate), "-o", f, `--data-format=LEI16@${R}`, text]);
  const b = fs.readFileSync(f); let at = 12;
  while (at < b.length) {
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
function far(a) {
  const taps = Array.from({ length: 120 }, (_, i) => [Math.floor(200 + rnd() * 0.35 * R), (rnd() - 0.5) * 0.5 * Math.exp(-i / 40)]);
  const out = new Float32Array(a.length + Math.round(0.4 * R)); let lp = 0;
  for (let i = 0; i < a.length; i++) { lp = lp * 0.6 + a[i] * 0.4; out[i] += lp; for (const [d, g] of taps) out[i + d] += lp * g; }
  return out;
}
function mix(a, b, snrDb) {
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
function childlike(a, factor) {
  const out = new Float32Array(Math.floor(a.length / factor));
  for (let i = 0; i < out.length; i++) { const t = i * factor, j = Math.floor(t), f = t - j; out[i] = a[j] * (1 - f) + (a[j + 1] ?? 0) * f; }
  return out;
}
/** A different room from far(): four combs and two all-passes (Schroeder), duller. (Unused now; see section 2.) */
function otherRoom(a) {
  const out = new Float32Array(a.length + Math.round(0.5 * R)); out.set(a);
  let lp = 0; const dull = out.map(x => (lp = lp * 0.7 + x * 0.3));
  const wet = new Float32Array(dull.length);
  for (const [d, g] of [[1557, 0.8], [1617, 0.79], [1491, 0.78], [1422, 0.77]]) { const buf = new Float32Array(dull.length); for (let i = 0; i < dull.length; i++) { buf[i] = dull[i] + (i >= d ? buf[i - d] * g : 0); wet[i] += buf[i] * 0.25; } }
  let y = wet; for (const [d, g] of [[225, 0.5], [556, 0.5]]) { const z = new Float32Array(y.length); for (let i = 0; i < y.length; i++) z[i] = -g * y[i] + (i >= d ? y[i - d] + g * z[i - d] : 0); y = z; }
  return dull.map((x, i) => x * 0.5 + y[i] * 0.5);
}
const shout = a => peakTo(a, 1).map(x => Math.tanh(x * 3) * 0.9);
const join = parts => { const out = new Float32Array(parts.reduce((s, p) => s + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };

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
const CHATTER = [
  "Mommy, can I have a snack?", "Oh my gosh, look at this!", "I'm going home after school.", "Hold me, I'm so tired.",
  "Hey Holly, do you want to play?", "Can we watch a movie tonight?", "That's my homework, give it back.", "Ho ho ho, merry Christmas!",
  "Show me the dog video again.", "Tell me a joke, please.", "Hey, where's my other shoe?", "Is it time for dinner yet?",
];
const ADULTS = ["Samantha", "Daniel", "Karen", "Fred", "Ralph", "Kathy", "Reed", "Sandy", "Shelley"];
const kids = [];
for (const v of ["Samantha", "Karen", "Shelley", "Flo", "Sandy"]) for (const factor of [1.26, 1.41, 1.5]) kids.push({ voice: v, factor, taught: !["Flo", "Sandy"].includes(v) });
kids.push({ voice: "Junior", factor: 1, taught: true });
const label = k => `${k.voice}${k.factor === 1 ? "" : "+" + Math.round(12 * Math.log2(k.factor))}`;
const song = music(8);
const kitchen = (() => { const n = 6 * R, out = new Float32Array(n); let lp = 0;
  for (let i = 0; i < n; i++) { lp = lp * 0.95 + (rnd() - 0.5) * 0.05; const t = i / R; out[i] = lp * 2 + Math.sin(2 * Math.PI * 120 * t) * 0.01 + (rnd() < 0.0004 ? (rnd() - 0.5) * 0.6 : 0); }
  return out; })();

// Recordings a parent would make: the name alone, 6 takes.
for (const k of kids) {
  k.recordings = [];
  for (const [rate, nudge] of [[160, 1.04], [185, 0.96], [210, 1.03], [175, 0.97], [200, 1.05], [190, 0.95]]) {
    k.recordings.push(roomTone(peakTo(pad(childlike(say(k.voice, rate, `${NAME}.`), k.factor * nudge), 0.4, 0.4), 0.4)));
  }
}
const trials = [];
for (const k of kids) for (const r of [185, 220]) {
  const base = pad(childlike(say(k.voice, r, `${NAME}, what time is it?`), k.factor), 1.2, 0.8);
  const shouted = pad(childlike(say(k.voice, r, `${NAME}! What time is it?`), k.factor), 1.2, 0.8);
  trials.push({ kid: k, cond: "close", a: peakTo(base, 0.5) });
  trials.push({ kid: k, cond: "quiet", a: peakTo(base, 0.05) });
  trials.push({ kid: k, cond: "far", a: peakTo(far(base), 0.12) });
  trials.push({ kid: k, cond: "shout", a: peakTo(shout(shouted), 0.6) });
  trials.push({ kid: k, cond: "music", a: mix(peakTo(base, 0.3), song, 0) });
  trials.push({ kid: k, cond: "kitchen", a: mix(peakTo(far(far(base)), 0.04), kitchen, 3) });
}
for (const t of trials) t.a = roomTone(t.a);
const tvParts = [];
for (const v of ADULTS) for (const line of TV) tvParts.push(peakTo(say(v, 175, line), 0.4), new Float32Array(R * 0.3));
const tv = join(tvParts);
const tvAll = roomTone(join([tv, mix(tv, song, 8)]));
const chatParts = [];
for (const k of kids.filter(x => x.taught)) for (const line of CHATTER) chatParts.push(peakTo(childlike(say(k.voice, 190, line), k.factor), 0.4), new Float32Array(R * 0.3));
const chatter = roomTone(join(chatParts));
console.log(`${NAME}: ${trials.length} test clips (${trials.filter(t => t.kid.taught).length} from taught kids), TV ${(tvAll.length / R / 60).toFixed(1)} min, kids chattering ${(chatter.length / R / 60).toFixed(1)} min`);

function report(labelText, hit, falses) {
  const by = {};
  trials.forEach((t, i) => { const key = t.kid.taught ? "taught" : "untaught"; by[key] = by[key] ?? [0, 0]; by[key][0] += hit[i] ? 1 : 0; by[key][1]++;
    const c = `${key[0]}:${t.cond}`; by[c] = by[c] ?? [0, 0]; by[c][0] += hit[i] ? 1 : 0; by[c][1]++; });
  const total = hit.filter(Boolean).length;
  console.log(`${labelText.padEnd(34)} heard ${String(total).padStart(3)}/${trials.length}  taught ${by.taught.join("/")}  untaught ${by.untaught.join("/")}  | false: TV ${falses.tv}, kids ${falses.kids}`);
  console.log("    " + Object.entries(by).filter(([k]) => k.includes(":")).map(([k, [h, n]]) => `${k} ${h}/${n}`).join("  "));
}

// ---- 1. the listener as it is ----
const baseFile = path.join(CLIPS, `base-${NAME.replace(/\W+/g, "_")}.json`);
const base = fs.existsSync(baseFile) ? JSON.parse(fs.readFileSync(baseFile, "utf8")) : {};
for (const [lbl, eager] of [["s10", false], ["eager", true]]) {
  if (base[lbl]) { report(`listener ${lbl}`, base[lbl].hit, base[lbl].falses); continue; }
  const boost = eager ? 2 : 1;
  const lines = NAME === "Hey Homie"
    ? [`▁HE Y ▁HO M I E :${boost} #0.05 @W`, `▁HE Y ▁HOME Y :${boost} #0.05 @W`, `▁HE Y ▁HO M Y :${boost} #0.05 @W`]
    : [`▁HO M I E :${boost} #0.05 @W`, `▁HOME Y :${boost} #0.05 @W`, `▁HO M Y :${boost} #0.05 @W`];
  await setKeywords(lines, eager);
  const hit = trials.map(t => kwsWakes(t.a) > 0);
  const falses = { tv: kwsWakes(tvAll), kids: kwsWakes(chatter) };
  base[lbl] = { hit, falses };
  report(`listener ${lbl}`, hit, falses);
}
fs.writeFileSync(baseFile, JSON.stringify(base));

// ---- 2. taught voices (template matching), alone and alongside the listener ----
// (Also tried: a second, "across the room" copy of each recording. With the
// test's own room model it lifted far clips 0 → 17 of 20, but with a
// different room model only 0 → 1, so it was flattering the test, not
// helping: left out.)
const taught = kids.filter(k => k.taught);
const people = taught.map(k => k.recordings.map(r => V.template(r)).filter(Boolean));
console.log("takes kept per kid:", taught.map((k, i) => `${label(k)} ${people[i].length}`).join(", "));
for (const slack of SLACKS) {
  const t0 = performance.now();
  const hit = trials.map(t => voiceWakes(t.a, people, slack) > 0);
  const falses = { tv: voiceWakes(tvAll, people, slack), kids: voiceWakes(chatter, people, slack) };
  const secs = (trials.reduce((s, t) => s + t.a.length, 0) + tvAll.length + chatter.length) / R;
  report(`voices ×${slack} (${((performance.now() - t0) / 10 / secs).toFixed(1)}% core)`, hit, falses);
  for (const b of ["s10", "eager"]) report(`  + listener ${b}`, hit.map((h, i) => h || base[b].hit[i]), { tv: falses.tv + base[b].falses.tv, kids: falses.kids + base[b].falses.kids });
}

// ---- 3. learned spellings: which ways of hearing the name fire on a kid's recordings ----
if (LEARN) {
  const CANDIDATES = NAME === "Hey Homie" ? [] : [
    "▁HO M I E", "▁HOME Y", "▁HO M Y", "▁HO ME Y", "▁HO M E Y", "▁HO M I", "▁HOME", "▁HO M", "▁O M I E", "▁OH M I E",
    "▁HO M M I E", "▁HO W M I E", "▁HA M I E", "▁HU M I E", "▁HO N I E", "▁HO L M I E", "▁HO P I E", "▁HO M EE",
  ];
  const ladder = [0.25, 0.15, 0.1, 0.07, 0.05, 0.035, 0.025, 0.015];
  const learned = new Map(); // kid -> [{spelling, threshold}]
  for (const k of taught) learned.set(k, []);
  for (const spelling of CANDIDATES) for (const thr of ladder) {
    try { await setKeywords([`${spelling} :2 #${thr} @W`], true); } catch { console.log("not a spelling the model has:", spelling); break; }
    for (const k of taught) {
      const fired = k.recordings.filter(r => kwsWakes(r) > 0).length;
      const got = learned.get(k);
      if (fired >= 4 && !got.some(x => x.spelling === spelling)) got.push({ spelling, threshold: thr, fired });
    }
  }
  for (const floor of [0.05, 0.035, 0.025]) {
    const lines = new Set(["▁HO M I E :2 #0.05 @W", "▁HOME Y :2 #0.05 @W", "▁HO M Y :2 #0.05 @W"]);
    for (const k of taught) for (const x of learned.get(k).sort((a, b) => b.threshold - a.threshold).slice(0, 3)) lines.add(`${x.spelling} :2 #${Math.max(floor, x.threshold)} @W`);
    await setKeywords([...lines], true);
    const hit = trials.map(t => kwsWakes(t.a) > 0);
    report(`learned spellings floor ${floor} (${lines.size} lines)`, hit, { tv: kwsWakes(tvAll), kids: kwsWakes(chatter) });
  }
  console.log("learned:", taught.map(k => `${label(k)}: ${learned.get(k).slice(0, 4).map(x => `${x.spelling}@${x.threshold}`).join(" | ")}`).join("\n  "));
}
process.exit(0);
