// Who said the name? When the wall screen wakes, the taught-voice matcher
// (public/kiosk-wake/voices.js, Listener.guess()) guesses whose voice it was,
// and is "sure" only when one person fits clearly better than the rest. This
// runs the real worker (sherpa-onnx in Node) with taught kid-like voices
// over the same clips as dev/wake-voices-eval.mjs and reports, for every
// wake: who it guessed, and whether it was sure.
//
//   node dev/wake-speaker-eval.mjs <public/kiosk-wake dir> [name]
//
// Voices: Samantha, Karen and Shelley each raised 4, 6 and 7 semitones (so
// three "siblings" per voice, the hard case), plus Junior. The tablet takes 8
// taught people, so 8 are taught (6 recordings of the name alone each) and
// Shelley +6 and +7 are siblings nobody taught. Flo and Sandy at the same
// heights are untaught strangers. Tested on "<name>, what
// time is it?" at two speeds: close, quiet, far, shouted, over loud music,
// across the kitchen. False wakes: TV lines and the kids chattering.
//
// It sweeps the "sure" margin (how much better the best person must fit than
// the second best: raw fits, which voices.js uses, and each relative to their
// own takes' typical fit) and prints how often a sure guess is wrong and how
// often a guess is sure, then a confusion matrix of what the worker itself
// reported (voices.js GUESS_MARGIN). WAKE_SPEAKER_DUMP=<file> also writes
// every wake's numbers, to try other rules without rerunning.
//
// Caveat: `say` repeats itself exactly, and its pitched-up voices differ only
// by pitch, so this flatters the matcher on same-speaker matches and is
// harsh on siblings. Real children vary more from take to take: expect fewer
// sure guesses in the kitchen, and check the "speaker" counts in the server
// log on the tablet.
//
// WAKE_SPEAKER_CROSS=1: taught on a phone, heard by the tablet in its frame at
// 48 kHz (the same two microphones as dev/wake-voices-eval.mjs
// WAKE_VOICES_CROSS=1), as at home.
import fs from "node:fs"; import vm from "node:vm"; import path from "node:path"; import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";

const dir = path.resolve(process.argv[2]);
const NAME = process.argv[3] ?? "Homie";
const CLIPS = path.join(path.dirname(new URL(import.meta.url).pathname), ".wake-eval-clips");
fs.mkdirSync(CLIPS, { recursive: true });
const CROSS = process.env.WAKE_SPEAKER_CROSS === "1";
const R = CROSS ? 48000 : 16000;
const MARGINS = (process.env.MARGINS ?? "1,1.05,1.1,1.15,1.2,1.25,1.3,1.4,1.5").split(",").map(Number);
const MODES = (process.env.MODES ?? "s10,eager").split(",");

// ---- the real worker + matcher, in Node ----
globalThis.require = createRequire(import.meta.url); globalThis.module = { exports: {} };
globalThis.__dirname = dir; globalThis.__filename = dir + "/x.js";
for (const k of ["readFileSync", "openSync", "existsSync", "statSync"]) { const o = fs[k]; fs[k] = (p, ...a) => o(typeof p === "string" && p.startsWith("file://") ? new URL(p).pathname : p, ...a); }
globalThis.self = globalThis; globalThis.location = { href: "file://" + dir + "/worker.js", search: "" };
let onMsg = () => {};
globalThis.postMessage = m => onMsg(m);
globalThis.importScripts = (...urls) => { for (const u of urls) vm.runInThisContext(fs.readFileSync(new URL(u).pathname, "utf8"), { filename: u }); };
vm.runInThisContext(fs.readFileSync(path.join(dir, "worker.js"), "utf8"));
const V = globalThis.HomeHubVoices;
/** To the listener's 16 kHz, the way the tablet's worker does it (worker.js resample()). */
function to16k(samples) {
  if (R === 16000) return samples;
  vm.runInThisContext("rs = null");
  return Float32Array.from(globalThis.resample(samples, R));
}
async function setKeywords(lines, eager, voices, voiceKeys) {
  const ready = new Promise((res, rej) => { onMsg = m => { if (m.type === "ready") res(); if (m.type === "error") rej(new Error(m.message)); }; });
  self.onmessage({ data: { type: "keywords", keywords: lines.join("\n"), lift: eager ? 3 : 1, paths: eager ? 32 : 8, voices, voiceKeys } });
  await ready;
}
/** Every wake in a clip, with the worker's full guess (voices.lastGuess) at that moment. */
function wakes(samples) {
  vm.runInThisContext("stream.free(); stream = spotter.createStream(); liftLevel = 0; liftGain = 1; if (voices) { voices.reset(); voices.holdOff = 0; }");
  const out = [];
  onMsg = m => {
    if (m.type !== "wake") return;
    const guess = vm.runInThisContext("voices ? voices.lastGuess : null");
    out.push({ via: m.via, speaker: m.speaker, guess: guess ? { person: guess.person, scores: [...guess.scores], same: guess.same ? [...guess.same] : null, relative: [...guess.relative], limits: guess.limits ? [...guess.limits] : null, firstScores: guess.firstScores ? [...guess.firstScores] : null, firstLimits: guess.firstLimits ? [...guess.firstLimits] : null, stretchFirst: guess.stretchFirst ? [...guess.stretchFirst] : null } : null });
  };
  for (let off = 0; off < samples.length; off += R / 50) self.onmessage({ data: { type: "audio", samples: samples.slice(off, off + R / 50), rate: R, at: 0 } });
  return out;
}

// ---- audio (as dev/wake-voices-eval.mjs) ----
function say(voice, rate, text) {
  const f = path.join(CLIPS, `${voice}-${rate}-${R === 16000 ? "" : `${R}-`}${text.replace(/\W+/g, "_").slice(0, 60)}.wav`);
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
const shout = a => peakTo(a, 1).map(x => Math.tanh(x * 3) * 0.9);
const join = parts => { const out = new Float32Array(parts.reduce((s, p) => s + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };

// ---- two microphones (WAKE_SPEAKER_CROSS=1; the same as dev/wake-voices-eval.mjs) ----
function biquad(a, type, f0, q, gainDb = 0) {
  const A = Math.pow(10, gainDb / 40), w = (2 * Math.PI * f0) / R, cs = Math.cos(w), al = Math.sin(w) / (2 * q);
  let b0, b1, b2, a0, a1, a2;
  if (type === "hp") { b0 = (1 + cs) / 2; b1 = -(1 + cs); b2 = (1 + cs) / 2; a0 = 1 + al; a1 = -2 * cs; a2 = 1 - al; }
  else if (type === "peak") { b0 = 1 + al * A; b1 = -2 * cs; b2 = 1 - al * A; a0 = 1 + al / A; a1 = -2 * cs; a2 = 1 - al / A; }
  else { const s = 2 * Math.sqrt(A) * al; b0 = A * ((A + 1) + (A - 1) * cs + s); b1 = -2 * A * ((A - 1) + (A + 1) * cs); b2 = A * ((A + 1) + (A - 1) * cs - s); a0 = (A + 1) - (A - 1) * cs + s; a1 = 2 * ((A - 1) - (A + 1) * cs); a2 = (A + 1) - (A - 1) * cs - s; }
  const out = new Float32Array(a.length); let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
  for (let i = 0; i < a.length; i++) { const y = (b0 * a[i] + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2) / a0; x2 = x1; x1 = a[i]; y2 = y1; y1 = y; out[i] = y; }
  return out;
}
const phoneMic = a => { let x = biquad(biquad(a, "hp", 220, 0.7), "peak", 3200, 1.2, 6); x = peakTo(x, 0.5); return x.map(v => v + (rnd() - 0.5) * 0.004); };
let fridge = 0;
const tabletMic = a => biquad(biquad(biquad(a, "hp", 90, 0.7), "peak", 300, 0.9, 6), "highshelf", 3000, 0.7, -9)
  .map((v, i) => { fridge += 1; return v + 0.004 * Math.sin(2 * Math.PI * 60 * fridge / R) + 0.002 * Math.sin(2 * Math.PI * 120 * fridge / R); });
const teachChannel = a => (CROSS ? to16k(phoneMic(a)) : roomTone(a));
const heardChannel = a => (CROSS ? roomTone(tabletMic(a)) : roomTone(a));

const TV = [
  "Coming up after the break, we'll look at the weather for the weekend and what it means for your plans.",
  "Hey, how are you doing? It's been a while. Come on in, make yourself at home.",
  "Oh me, oh my, look at the time. We should get going if we want to catch the start of the game.",
  "Homework comes first, then you can watch one more episode before bed.",
  "A homie of mine told me about this place, and the tacos are honestly the best in town.",
  "Hey honey, did you remember to pick up the milk on the way home?",
];
const CHATTER = ["Mommy, can I have a snack?", "Oh my gosh, look at this!", "I'm going home after school.", "Hold me, I'm so tired.", "Ho ho ho, merry Christmas!", "Show me the dog video again."];
const ADULTS = ["Samantha", "Daniel", "Karen", "Fred", "Kathy", "Shelley"];
// Ten kid-like voices; the tablet takes at most 8 taught people, so Shelley +6
// and +7 stay untaught: siblings of a taught kid, the worst case for a wrong
// "sure". Flo and Sandy are untaught strangers.
const kids = [];
for (const v of ["Samantha", "Karen", "Shelley", "Flo", "Sandy"]) for (const factor of [1.26, 1.41, 1.5]) {
  kids.push({ voice: v, factor, taught: !["Flo", "Sandy"].includes(v) && !(v === "Shelley" && factor > 1.3), sibling: v === "Shelley" && factor > 1.3 });
}
kids.push({ voice: "Junior", factor: 1, taught: true });
const label = k => `${k.voice.slice(0, 4)}${k.factor === 1 ? "" : "+" + Math.round(12 * Math.log2(k.factor))}`;
const song = music(8);
const kitchen = (() => { const n = 6 * R, out = new Float32Array(n); let lp = 0;
  for (let i = 0; i < n; i++) { lp = lp * 0.95 + (rnd() - 0.5) * 0.05; const t = i / R; out[i] = lp * 2 + Math.sin(2 * Math.PI * 120 * t) * 0.01 + (rnd() < 0.0004 ? (rnd() - 0.5) * 0.6 : 0); }
  return out; })();

for (const k of kids) {
  k.recordings = [];
  for (const [rate, nudge] of [[160, 1.04], [185, 0.96], [210, 1.03], [175, 0.97], [200, 1.05], [190, 0.95]]) {
    k.recordings.push(teachChannel(peakTo(pad(childlike(say(k.voice, rate, `${NAME}.`), k.factor * nudge), CROSS ? 0.5 : 0.4, 0.4), 0.4)));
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
for (const t of trials) t.a = heardChannel(t.a);
const tvParts = [];
for (const v of ADULTS) for (const line of TV) tvParts.push(peakTo(say(v, 175, line), 0.4), new Float32Array(R * 0.3));
const tvAll = heardChannel(join([join(tvParts), mix(join(tvParts), song, 8)]));
const chatParts = [];
for (const k of kids.filter(x => x.taught)) for (const line of CHATTER) chatParts.push(peakTo(childlike(say(k.voice, 190, line), k.factor), 0.4), new Float32Array(R * 0.3));
const chatter = heardChannel(join(chatParts));

const taught = kids.filter(k => k.taught);
const people = taught.map(k => k.recordings.map(r => V.template(r)).filter(Boolean));
// Opaque keys, as the server sends them (any 16+ characters of A–Z, a–z, 0–9, _ and -).
const keys = taught.map((_, i) => `taught-voice-${String(i).padStart(4, "0")}`);
// Each person's own limit and typical fit, as the listener works them out.
const shape = new V.Listener(people, V.SLACK, keys).people;
console.log(`${NAME}: ${trials.length} clips (${trials.filter(t => t.kid.taught).length} from the ${taught.length} taught kids), TV ${(tvAll.length / R / 60).toFixed(1)} min, chatter ${(chatter.length / R / 60).toFixed(1)} min`);
console.log("taught:", taught.map((k, i) => `${label(k)} (${people[i].length} takes, typical ${shape[i].typical.toFixed(1)}, limit ${shape[i].limit.toFixed(1)})`).join(", "));

/**
 * The guess at a given margin, from the raw numbers (the same rule as
 * voices.js guess(), with the margin and the score swapped in): `relative`
 * compares each person's fit to their own takes' typical fit; `raw` doesn't.
 */
function decide(g, margin, how) {
  if (!g || g.person < 0) return { person: -1, sure: false };
  // Since 2026-12-20 voices.js compares everyone on the best person's stretch (`same`) and needs the
  // first look to have found that stretch close (`stretchFirst`); `raw` is exactly its rule.
  if (g.same && how === "raw") {
    const p = g.person, second = Math.min(...g.same.filter((_, q) => q !== p).map(v => v ?? Infinity));
    const near = (g.stretchFirst[p] ?? Infinity) <= g.firstLimits[p] * V.CHECK_LOOSE;
    const sure = g.scores[p] <= g.limits[p] * V.GUESS_FIT && near && (!Number.isFinite(second) || second >= g.same[p] * margin);
    return { person: p, sure };
  }
  const values = how === "raw" ? g.scores : g.relative;
  const order = values.map((v, p) => [v ?? Infinity, p]).sort((a, b) => a[0] - b[0]);
  const [best, p] = order[0];
  if (!Number.isFinite(best)) return { person: -1, sure: false };
  const second = order[1]?.[0] ?? Infinity;
  // The listener's own limit for those scores (the second look's, since 2026-12-20).
  const sure = g.scores[p] <= (g.limits ? g.limits[p] * (V.GUESS_FIT ?? 1) : shape[p].limit) && (!Number.isFinite(second) || second >= best * margin);
  return { person: p, sure };
}

const pct = (a, b) => (b ? `${((100 * a) / b).toFixed(1)}%` : "-");
for (const mode of MODES) {
  const eager = mode === "eager";
  const boost = eager ? 2 : 1;
  const lines = NAME === "Hey Homie"
    ? [`▁HE Y ▁HO M I E :${boost} #0.05 @W`, `▁HE Y ▁HOME Y :${boost} #0.05 @W`, `▁HE Y ▁HO M Y :${boost} #0.05 @W`]
    : [`▁HO M I E :${boost} #0.05 @W`, `▁HOME Y :${boost} #0.05 @W`, `▁HO M Y :${boost} #0.05 @W`];
  await setKeywords(lines, eager, people, keys);
  // One wake per clip (the first): what Talk would carry to the server.
  const results = trials.map(t => ({ t, wake: wakes(t.a)[0] ?? null }));
  const falseWakes = [...wakes(tvAll).map(w => ({ ...w, src: "tv" })), ...wakes(chatter).map(w => ({ ...w, src: "chatter" }))];
  // WAKE_SPEAKER_DUMP=<file>: every wake's raw numbers, for trying other rules without rerunning.
  if (process.env.WAKE_SPEAKER_DUMP) {
    fs.writeFileSync(`${process.env.WAKE_SPEAKER_DUMP}.${mode}.json`, JSON.stringify({
      people: shape.map(p => ({ typical: p.typical, limit: p.limit })),
      wakes: results.filter(r => r.wake).map(({ t, wake }) => ({ who: t.kid.taught ? taught.indexOf(t.kid) : t.kid.sibling ? "sibling" : "stranger", kid: label(t.kid), cond: t.cond, via: wake.via, guess: wake.guess })),
      falseWakes: falseWakes.map(w => ({ via: w.via, src: w.src, guess: w.guess })),
    }));
  }
  const woke = results.filter(r => r.wake);
  console.log(`\n=== listener ${mode}: woke on ${woke.length}/${trials.length} clips (taught ${woke.filter(r => r.t.kid.taught).length}/${trials.filter(t => t.kid.taught).length}, by voice ${woke.filter(r => r.wake.via === "voice").length}); false wakes ${falseWakes.length}`);
  for (const how of ["relative", "raw"]) {
    console.log(`  ${how} fit, margin: sure on taught (wrong among them) | sure on untaught (all wrong) | sure on false wakes | wrong among all sure`);
    for (const margin of MARGINS) {
      let tSure = 0, tWrong = 0, tAll = 0, sSure = 0, sAll = 0, uSure = 0, uAll = 0, fSure = 0;
      for (const { t, wake } of woke) {
        const d = decide(wake.guess, margin, how);
        if (t.kid.taught) { tAll++; if (d.sure) { tSure++; if (taught[d.person] !== t.kid) tWrong++; } }
        else if (t.kid.sibling) { sAll++; if (d.sure) sSure++; }
        else { uAll++; if (d.sure) uSure++; }
      }
      for (const w of falseWakes) if (decide(w.guess, margin, how).sure) fSure++;
      console.log(`    ×${margin.toFixed(2)}  ${pct(tSure, tAll).padStart(6)} (${tWrong}/${tSure} wrong)  |  siblings ${sSure}/${sAll}, strangers ${uSure}/${uAll}  |  ${fSure}/${falseWakes.length}  |  ${pct(tWrong + sSure + uSure, tSure + sSure + uSure)}`);
    }
  }
  // What the worker itself reported (voices.js GUESS_MARGIN), and the confusion matrix.
  const cols = [...taught.map(label), "unsure"];
  const untaughtRows = kids.filter(k => !k.taught && k.sibling);
  const rows = [...taught, ...untaughtRows, { voice: "strangers", factor: 1 }];
  const matrix = rows.map(() => new Array(cols.length).fill(0));
  const byCond = {};
  for (const { t, wake } of woke) {
    const row = t.kid.taught ? taught.indexOf(t.kid) : t.kid.sibling ? taught.length + untaughtRows.indexOf(t.kid) : rows.length - 1;
    const sure = wake.speaker?.sure === true;
    const col = sure ? keys.indexOf(wake.speaker.key) : cols.length - 1;
    matrix[row][col]++;
    const c = (byCond[t.cond] = byCond[t.cond] ?? { woke: 0, sure: 0, right: 0, untaughtSure: 0 });
    c.woke++;
    if (sure && t.kid.taught) { c.sure++; if (col === row) c.right++; }
    if (sure && !t.kid.taught) c.untaughtSure++;
  }
  console.log(`  as the tablet reports it (raw fit, margin ×${V.GUESS_MARGIN}): rows = who spoke, columns = sure guess`);
  console.log("    " + "".padEnd(10) + cols.map(c => c.padStart(8)).join(""));
  rows.forEach((k, i) => console.log("    " + (k.voice === "strangers" ? "strangers" : `${label(k)}${k.taught ? "" : "*"}`).padEnd(10) + matrix[i].map(n => String(n || ".").padStart(8)).join("")));
  console.log("    (* not taught: any sure guess on that row is wrong)");
  console.log("  by condition: " + Object.entries(byCond).map(([c, v]) => `${c} sure ${v.sure} (right ${v.right}) of ${v.woke} woke, untaught sure ${v.untaughtSure}`).join("; "));
  const falseSure = falseWakes.filter(w => w.speaker?.sure);
  // TV voices are never taught, so a sure guess there is wrong; the chatter is the taught kids themselves.
  console.log(`  false wakes with a sure guess: ${falseSure.length}/${falseWakes.length} (TV ${falseSure.filter(w => w.src === "tv").length}/${falseWakes.filter(w => w.src === "tv").length}, taught kids' chatter ${falseSure.filter(w => w.src === "chatter").length}/${falseWakes.filter(w => w.src === "chatter").length})`);
}
process.exit(0);
