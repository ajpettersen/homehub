// Can someone stop a ringing timer by voice? Runs public/kiosk-wake/worker.js
// in Node (as dev/wake-eval.mjs does) over `say` clips of "stop", "turn it
// off" and "<name>, stop" mixed with the wall screen's own alarm (the "bells"
// pattern production uses, synthesized here exactly as lib/kioskAudio.ts plays
// it), at several echo levels: what's left of the alarm in the microphone
// after the browser's echo cancellation. -inf is a perfect canceller, 0 dB is
// none at all (the bells as loud as the voice).
//
//   node dev/timer-stop-eval.mjs <public/kiosk-wake dir> <name keyword lines file> [stop thresholds…]
//
// The name lines are the server's wakeKeywordLine(name, sensitivity); the stop
// lines are built here from the same pieces the server sends (stopKeywordLines),
// once per threshold. False stops: ~10 minutes of TV-like lines (several say
// "stop" or "off") read in 9 voices; while a timer rings only a 30 s window
// counts, so the line also gives the chance of a false stop during one ring.
import fs from "node:fs"; import vm from "node:vm"; import path from "node:path"; import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";

const dir = path.resolve(process.argv[2]);
const nameLines = fs.readFileSync(process.argv[3], "utf8").trim();
const thresholds = (process.argv.slice(4).length ? process.argv.slice(4) : ["0.1", "0.15", "0.2", "0.25", "0.3"]).map(Number);
const NAME = process.env.TIMER_EVAL_NAME ?? "Homie";
const CLIPS = path.join(path.dirname(new URL(import.meta.url).pathname), ".wake-eval-clips");
fs.mkdirSync(CLIPS, { recursive: true });
const R = Number(process.env.WAKE_EVAL_RATE ?? 16000);
// The server's stop pieces (wakeWord.ts stopKeywordLines: wakeSpellings("stop"), wakeSpellings("turn it off")).
const STOP_PIECES = [["▁ST", "O", "P"], ["▁S", "T", "O", "P"], ["▁TURN", "▁IT", "▁OF", "F"], ["▁T", "UR", "N", "▁IT", "▁OF", "F"], ["▁TURN", "▁I", "T", "▁OF", "F"], ["▁TURN", "▁IT", "▁O", "FF"]];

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
  self.onmessage({ data: { type: "keywords", keywords: text, lift: 1, paths: 8 } });
  await ready;
}
/** What the worker reported over one clip: "wake" and/or "stop". */
function heard(samples) {
  const got = new Set();
  vm.runInThisContext("stream.free(); stream = spotter.createStream(); liftLevel = 0; liftGain = 1;");
  onMsg = m => { if (m.type === "wake" || m.type === "stop") got.add(m.type); };
  const size = R / 50;
  for (let off = 0; off < samples.length; off += size) self.onmessage({ data: { type: "audio", samples: samples.slice(off, Math.min(samples.length, off + size)), rate: R, at: 0 } });
  return got;
}
function count(samples, type) {
  let n = 0;
  vm.runInThisContext("stream.free(); stream = spotter.createStream(); liftLevel = 0; liftGain = 1;");
  onMsg = m => { if (m.type === type) n++; };
  const size = R / 50;
  for (let off = 0; off < samples.length; off += size) self.onmessage({ data: { type: "audio", samples: samples.slice(off, Math.min(samples.length, off + size)), rate: R, at: 0 } });
  return n;
}

// ---- audio ----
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
let seed = 11; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const rms = a => Math.sqrt(a.reduce((s, x) => s + x * x, 0) / Math.max(1, a.length));
const peakTo = (a, p) => { let m = 0; for (const x of a) m = Math.max(m, Math.abs(x)); return a.map(x => x * p / (m || 1)); };
const pad = (a, before, after) => { const out = new Float32Array(Math.round((before + after) * R) + a.length); out.set(a, Math.round(before * R)); return out; };
function far(a) {
  const taps = Array.from({ length: 120 }, (_, i) => [Math.floor(200 + rnd() * 0.35 * R), (rnd() - 0.5) * 0.5 * Math.exp(-i / 40)]);
  const out = new Float32Array(a.length + Math.round(0.4 * R)); let lp = 0;
  for (let i = 0; i < a.length; i++) { lp = lp * 0.6 + a[i] * 0.4; out[i] += lp; for (const [d, g] of taps) out[i + d] += lp * g; }
  return out;
}
/** The "bells" alarm (lib/kioskAudio.ts ALARM_PATTERNS.bells): two struck notes and their 2.76× partials, every 3 s. */
function bells(seconds) {
  const n = Math.round(seconds * R), out = new Float32Array(n);
  const notes = [{ at: 0, length: 2.2, f: 1318.51 }, { at: 0.6, length: 2.2, f: 1046.5 }];
  for (let start = 0; start < seconds; start += 3) {
    for (const note of notes) for (const [f, level, len] of [[note.f, 0.68, note.length], [note.f * 2.76, 0.17, note.length * 0.6]]) {
      if (f >= R / 2) continue;
      const from = Math.round((start + note.at) * R), count = Math.round(len * R);
      for (let i = 0; i < count && from + i < n; i++) {
        const t = i / R;
        // exponential fade from `level` to 0.0001 over the note's length (after a 10 ms attack)
        const g = t < 0.01 ? level * (t / 0.01) : level * Math.pow(0.0001 / level, (t - 0.01) / (len - 0.01));
        out[from + i] += Math.sin(2 * Math.PI * f * t) * g;
      }
    }
  }
  return out;
}
/** `speech` with the alarm under it, the alarm `db` relative to the speech (null = no alarm). Random phase in the 3 s cycle. */
function withAlarm(speech, db, alarm) {
  if (db === null) return speech;
  const k = rms(speech.filter(x => Math.abs(x) > 0.01)) / rms(alarm) * Math.pow(10, db / 20);
  const offset = Math.floor(rnd() * 3 * R);
  return speech.map((x, i) => x + alarm[(i + offset) % alarm.length] * k);
}
let hum = 0;
const roomTone = a => a.map(x => { hum = hum * 0.97 + (rnd() - 0.5) * 0.03; return x + hum * 0.018; });

const VOICES = ["Samantha", "Daniel", "Karen", "Reed", "Sandy", "Shelley", "Eddy", "Flo", "Grandma", "Grandpa", "Fred", "Kathy"];
const RATES = [160, 210];
const alarm = bells(12);
const LEVELS = [["clean", null], ["echo-20", -20], ["echo-10", -10], ["echo-0", 0]];
const trials = [];
for (const v of VOICES) for (const r of RATES) {
  for (const [phrase, kind] of [["Stop!", "stop"], ["Stop the timer.", "stop"], ["Okay, stop.", "stop"], ["Turn it off.", "stop"], [`${NAME}, stop.`, "name"]]) {
    const base = pad(say(v, r, phrase), 1.0, 0.8);
    for (const [label, db] of LEVELS) {
      trials.push({ cond: `${kind}:${label}`, kind, a: withAlarm(peakTo(base, 0.4), db, alarm) });
      if (label === "echo-10") trials.push({ cond: `${kind}:far+echo-10`, kind, a: withAlarm(peakTo(far(base), 0.12), db, alarm) });
    }
  }
}
const TV = [
  "Coming up after the break, we'll look at the weather for the weekend and what it means for your plans.",
  "Stop by the store on your way home and grab some bread, would you?",
  "The bus stop is right on the corner, you can't miss it.",
  "We just can't stop now, not when we're this close to the finish line.",
  "Turn left at the light, then it's the third house on the right.",
  "She took off early to beat the traffic, and honestly I don't blame her.",
  "Don't stop, keep going, you're doing great, two more laps.",
  "The home team scored twice in the final minutes to take the lead.",
  "In today's episode, we talk with a chef about simple weeknight dinners.",
  "Hey, turn it up, this is my favorite part of the show.",
  "Is the oven off? I think I left it on when we went out.",
  "Hold on, let me stop the video and go back a little.",
];
/** The lines read in 9 voices, joined, with and without the alarm under them. */
function tvOf(lines) {
  const parts = [];
  for (const v of VOICES.slice(0, 9)) for (const line of lines) parts.push(peakTo(say(v, 175, line), 0.4), new Float32Array(R * 0.3));
  const out = new Float32Array(parts.reduce((s, p) => s + p.length, 0)); { let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } }
  return [out, withAlarm(out, -10, bells(out.length / R + 3))];
}
// Lines that say "stop" or "off" (a TV that does is expected to stop the ring), and lines that don't.
const SAYS_IT = /\b(stop|off)\b/i;
const tvWith = tvOf(TV.filter(line => SAYS_IT.test(line)));
const tvWithout = tvOf(TV.filter(line => !SAYS_IT.test(line)));
const mins = a => a[0].length / R / 60 * 2;

for (const threshold of thresholds) {
  const stopLines = STOP_PIECES.map(p => `${p.join(" ")} :1 #${threshold} @STOP_1`).join("\n");
  await setKeywords(`${nameLines}\n${stopLines}`);
  // Per condition: how often "stop" itself fired, and how often anything did (the name opens Talk, which hears "stop" too).
  const by = {};
  for (const t of trials) {
    const got = heard(roomTone(t.a));
    const row = (by[t.cond] = by[t.cond] ?? { stop: 0, name: 0, any: 0, n: 0 });
    row.stop += got.has("stop") ? 1 : 0; row.name += got.has("wake") ? 1 : 0; row.any += got.size > 0 ? 1 : 0; row.n++;
  }
  console.log(`stop #${threshold}`);
  for (const [k, r] of Object.entries(by)) console.log(`  ${k.padEnd(20)} stop ${String(r.stop).padStart(3)}/${r.n}  name ${String(r.name).padStart(3)}/${r.n}  either ${String(r.any).padStart(3)}/${r.n}`);
  for (const [label, set] of [["TV saying stop/off", tvWith], ["other TV", tvWithout]]) {
    const n = count(roomTone(set[0]), "stop") + count(roomTone(set[1]), "stop");
    const perHour = n / mins(set) * 60;
    console.log(`  false stops, ${label}: ${n} in ${mins(set).toFixed(1)} min (${perHour.toFixed(1)}/h; ${((1 - Math.exp(-perHour / 120)) * 100).toFixed(1)}% chance in one 30 s ring)`);
  }
}
process.exit(0);
