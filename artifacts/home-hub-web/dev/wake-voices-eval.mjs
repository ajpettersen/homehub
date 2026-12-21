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
//
// WAKE_VOICES_CROSS=1: taught on one device, heard on another, as at home
// (takes recorded in Settings on a phone, heard by the tablet in its frame).
// The takes go through a phone's microphone (low end cut, bright, its own
// quiet room hiss, levelled) and are brought to 16 kHz; everything the tablet
// hears goes through its microphone behind the frame (boomy low mids, dull
// top, the kitchen's hum) at 48 kHz, through the worker's own resampling.
// VOICES_JS=<file> runs another voices.js (to compare a change); VOICES_ONLY=1
// skips the keyword listener's numbers.
//
// WAKE_VOICES_FAMILY=1: the one to run before changing what a taught voice may
// wake on. Families whose takes disagree the way children's do, and 11-13
// minutes each of ordinary talk near the tablet, the taught voices alone (no
// keyword listener). Six families with everyday lines, then four with other
// voices and lines that sound like the name on purpose. WAKE_FAMILY_ONLY=0,6 picks some;
// WAKE_FAMILY_SEED=1 records them all afresh (other takes, other ways of saying each line);
// WAKE_VOICES_DUMP=<folder> keeps the sounds and WAKE_VOICES_FROM=<folder>
// reads them back (making them takes about 3 minutes a family); VOICES_JS may
// then be several files, comma-separated.
import fs from "node:fs"; import vm from "node:vm"; import path from "node:path"; import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";

const dir = path.resolve(process.argv[2]);
const NAME = process.argv[3] ?? "Homie";
const CLIPS = path.join(path.dirname(new URL(import.meta.url).pathname), ".wake-eval-clips");
fs.mkdirSync(CLIPS, { recursive: true });
const FAMILY = process.env.WAKE_VOICES_FAMILY === "1";
const CROSS = FAMILY || process.env.WAKE_VOICES_CROSS === "1";
const R = CROSS ? 48000 : 16000;
const VOICES_ONLY = process.env.VOICES_ONLY === "1";
const SLACKS = (process.env.SLACKS ?? "1.1,1.2,1.3,1.4").split(",").map(Number);
const LEARN = process.env.LEARN === "1";

// ---- the real worker + matcher, in Node ----
globalThis.require = createRequire(import.meta.url); globalThis.module = { exports: {} };
globalThis.__dirname = dir; globalThis.__filename = dir + "/x.js";
for (const k of ["readFileSync", "openSync", "existsSync", "statSync"]) { const o = fs[k]; fs[k] = (p, ...a) => o(typeof p === "string" && p.startsWith("file://") ? new URL(p).pathname : p, ...a); }
globalThis.self = globalThis; globalThis.location = { href: "file://" + dir + "/worker.js", search: "" };
let onMsg = () => {};
globalThis.postMessage = m => onMsg(m);
globalThis.importScripts = (...urls) => { for (const u of urls) vm.runInThisContext(fs.readFileSync(new URL(u).pathname, "utf8"), { filename: u }); };
vm.runInThisContext(fs.readFileSync(path.join(dir, "worker.js"), "utf8"));
const VOICES_FILES = (process.env.VOICES_JS ?? path.join(dir, "voices.js")).split(",").map(file => path.resolve(file));
const loadVoices = file => { vm.runInThisContext(fs.readFileSync(file, "utf8")); return globalThis.HomeHubVoices; };
const V = loadVoices(VOICES_FILES[0]);
/** To the listener's 16 kHz, the way the tablet's worker does it (worker.js resample()). */
function to16k(samples) {
  if (R === 16000) return samples;
  vm.runInThisContext("rs = null");
  return Float32Array.from(globalThis.resample(samples, R));
}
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
/** Time spent in Listener.push (not resampling or building it), the slowest 20 ms piece, and second looks, per clip set. */
const load = { ms: 0, secs: 0, slowest: 0, looks: 0, pieces: [] };
function voiceWakes(samples, people, slack) {
  const listener = new V.Listener(people, slack);
  const x = to16k(samples);
  let n = 0;
  for (let off = 0; off < x.length; off += 320) {
    const t = performance.now();
    if (listener.push(x.subarray(off, off + 320))) n++;
    const ms = performance.now() - t;
    load.ms += ms; load.pieces.push(ms); if (ms > load.slowest) load.slowest = ms;
  }
  load.secs += x.length / 16000; load.looks += listener.looks ?? 0;
  return n;
}
function loadLine(what) {
  const pieces = load.pieces.sort((a, b) => a - b);
  const line = `    ${what}: push ${((100 * load.ms) / 1000 / load.secs).toFixed(2)}% of a core, 20 ms pieces p99 ${pieces[Math.floor(0.99 * pieces.length)].toFixed(2)} ms, slowest ${load.slowest.toFixed(1)} ms, second looks ${(load.looks / (load.secs / 60)).toFixed(0)} a minute`;
  Object.assign(load, { ms: 0, secs: 0, slowest: 0, looks: 0, pieces: [] });
  return line;
}
/**
 * How close one person's taught voice came in a clip: the best second-look fit
 * of `who`'s takes divided by guess()'s limit for them. A figure for comparing
 * microphones, not what wakes it (that's closeness() in voices.js, which the
 * tablet reports as voiceBestRatio). Read from the listener's guess every
 * 0.2 s, which covers its 2.5 s.
 */
function closest(samples, people, slack, who) {
  const listener = new V.Listener(people, slack);
  const x = to16k(samples);
  let best = Infinity;
  for (let off = 0, i = 0; off < x.length; off += 320, i++) {
    const woke = listener.push(x.subarray(off, off + 320));
    if (!woke && i % 10 !== 9 && off + 320 < x.length) continue;
    const guess = woke ? listener.heard : listener.guess();
    // (The listener keeps at most 8 people: the rest never come close.)
    const limit = guess?.limits ? guess.limits[who] : listener.people[who]?.limit;
    if (guess && Number.isFinite(guess.scores[who]) && limit > 0) best = Math.min(best, guess.scores[who] / limit);
  }
  return best;
}

// ---- audio (as dev/wake-eval.mjs) ----
/** `pitch`: semitones up or down without changing the voice's own shape ([[pbas]]; only the family mode uses it). */
function say(voice, rate, text, pitch = 0) {
  // The family mode says the name with different punctuation (it changes the tune), so its files keep that apart.
  const words = FAMILY ? text.replace(/[.!?,]/g, mark => ({ ".": "", "!": " x", "?": " q", ",": " c" })[mark]) : text;
  const f = path.join(CLIPS, `${voice}-${rate}-${R === 16000 ? "" : `${R}-`}${pitch ? `p${pitch}-` : ""}${words.replace(/\W+/g, "_").slice(0, 60)}.wav`);
  if (!fs.existsSync(f)) execFileSync("say", ["-v", voice, "-r", String(rate), "-o", f, `--data-format=LEI16@${R}`, pitch ? `[[pbas ${pitch > 0 ? "+" : ""}${pitch}]] ${text}` : text]);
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

// ---- two microphones (WAKE_VOICES_CROSS=1) ----
/** One RBJ biquad over the whole clip: "hp" (high-pass), "peak" or "highshelf", at rate R. */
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
/** A phone held to record a take in Settings: low end cut, a bright presence peak, its own quiet room (hiss, no hum), levelled by its gain control. */
const phoneMic = a => { let x = biquad(biquad(a, "hp", 220, 0.7), "peak", 3200, 1.2, 6); x = peakTo(x, 0.5); return x.map(v => v + (rnd() - 0.5) * 0.004); };
/** The tablet behind its wooden frame: boomy low mids, a dull top, and the kitchen's hum on top of the usual room. */
let fridge = 0;
const tabletMic = a => biquad(biquad(biquad(a, "hp", 90, 0.7), "peak", 300, 0.9, 6), "highshelf", 3000, 0.7, -9)
  .map((v, i) => { fridge += 1; return v + 0.004 * Math.sin(2 * Math.PI * 60 * fridge / R) + 0.002 * Math.sin(2 * Math.PI * 120 * fridge / R); });
/** What a take or a clip goes through before voices.js hears it. */
const teachChannel = a => (CROSS ? to16k(phoneMic(a)) : roomTone(a));
const heardChannel = a => (CROSS ? roomTone(tabletMic(a)) : roomTone(a));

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

// ---- WAKE_VOICES_FAMILY=1: whole families whose takes disagree, and their ordinary talk ----
// Why it's here: on 2026-12-21 the second look (PR #274) woke the owner's
// screen on ordinary kitchen talk, 14 times in 13 minutes, and nothing above
// showed it: `say` takes agree with each other far better than a child's, so
// every limit was tight, and the only talk was TV and 3 minutes of chatter.
// Here each family has 4 taught people, who vary from take to take the way
// people do: pitch (moved without moving the voice's own shape, [[pbas]]),
// speed, uneven stretching inside the word (WSOLA), effort (dull and soft to
// bright and shouted), distance from the phone, and an odd take now and then
// ("Hey Homie", "um, Homie"). Takes go through the same steps as Settings
// (voices.js template(), oddOneOut() at the sixth take, one more recorded).
// Then the same people, varying the same way, say the name to the tablet, and
// spend 11 to 13 minutes a family just talking near it.
const FAMILY_NAMES = ["name.", "name!", "name?", "name,"];
/** A word or line said by someone who varies: `vary` 0 = like `say`, 1 = like a child. */
function spoken(person, text, vary, { warp = true } = {}) {
  const swing = by => (rnd() * 2 - 1) * by * vary;
  const pitch = Math.round(swing(6)), rate = 5 * Math.round((185 * Math.exp(swing(0.3))) / 5);
  let a = childlike(say(person.voice, rate, text, pitch), person.factor * (1 + swing(0.05)));
  if (warp) a = unevenly(a, 0.35 * vary);
  // Effort: softer is duller, louder is brighter; and a shout clips.
  a = biquad(a, "highshelf", 1500, 0.7, swing(8));
  if (rnd() < 0.2 * vary) a = shout(a);
  return a;
}
/** The same sound with its speed wandering by up to `by` either way (WSOLA, 30 ms windows): vowels held, endings clipped. */
function unevenly(a, by) {
  if (by <= 0) return a;
  const W = 2 * Math.round(0.015 * R), H = W / 2, S = Math.round(0.006 * R);
  const knots = Array.from({ length: 5 }, () => Math.exp((rnd() * 2 - 1) * by));
  const out = new Float32Array(Math.ceil(a.length * 1.8) + 2 * W);
  let from = 0, last = -1, to = 0;
  while (from + W + S < a.length && to + W < out.length) {
    let at = Math.round(from);
    if (last >= 0) {
      // The piece near `from` that carries on best from the last one.
      let best = -Infinity;
      for (let d = -S; d <= S; d += 4) {
        const c = Math.round(from) + d;
        if (c < 0) continue;
        let sum = 0; for (let i = 0; i < H; i += 6) sum += a[c + i] * a[last + H + i];
        if (sum > best) { best = sum; at = c; }
      }
    }
    for (let i = 0; i < W; i++) out[to + i] += a[at + i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / W));
    last = at; to += H;
    const x = (4 * from) / a.length, k = Math.min(3, Math.floor(x));
    from += H * (knots[k] + (knots[k + 1] - knots[k]) * (x - k));
  }
  return out.slice(0, to + H);
}
const TALK = [
  "Can you pass me the milk, please?", "Where did you put your backpack?", "I don't want to wear that one.", "We're leaving in ten minutes, everybody.",
  "What do you want on your sandwich?", "He took my spot again.", "Did you brush your teeth yet?", "I already told you, it's on the counter.",
  "No, that's mine, I had it first.", "How was school today?", "It was good. We had gym and then music.", "Can I go over to a friend's house after lunch?",
  "Let me finish this email and then I'll help you.", "Who left the fridge open?", "I'm so hungry, what's for dinner?", "We're having tacos, I think, or maybe pasta.",
  "Put your shoes by the door, please.", "Mom, he's looking at me.", "Okay, five more minutes and then it's time to go.", "Do we have any more bananas?",
  "I think there's one left in the bowl.", "She said the game got moved to Saturday morning.", "What time do we need to be there?", "Probably eight thirty, so we should leave by eight.",
  "Don't forget your water bottle.", "I can't find my other glove anywhere.", "Look in the bin under the bench.", "It's not there, I looked already.",
  "Could you grab the paper towels, I spilled some juice.", "That's so funny, do it one more time.", "Stop kicking the table, please.", "I need you to sign this for my teacher.",
  "The bus comes in fifteen minutes.", "Is it going to snow today or tomorrow?", "Tomorrow, I think, but not very much.", "Turn that down a little, I'm on the phone.",
  "Are you coming home before supper or after?", "After, I have a meeting until six.", "Then I'll pick up the kids and we'll meet you there.", "Can you show me how to open this?",
  "Hold it at the bottom and twist the top.", "You did it, nice work.", "I got a hundred on my spelling test.", "That's amazing, let's put it up on the wall.",
  "Whose turn is it to feed the dog?", "I did it yesterday, so it's your turn.", "He's only had half a cup this morning.", "The dishwasher is clean, somebody needs to empty it.",
  "I'll do the top and you do the bottom.", "Careful, that pan is still really hot.", "Smells good in here, what are you making?", "Just some soup and grilled cheese.",
  "We need to call grandma back tonight.", "She wants to know what we're doing for the holidays.", "Go wash your hands and come sit down.", "I don't like the crust, can you cut it off?",
  "You have to eat at least three more bites.", "Did anybody see where I left my keys?", "They're hanging up on the hook where they belong.", "Alright, coats on, let's go, let's go.",
];
/** Four taught people each; a few voices are brothers and sisters (the same voice, raised differently). */
const FAMILIES = [
  [["Samantha", 1.33], ["Samantha", 1.2], ["Karen", 1], ["Daniel", 1]],
  [["Tessa", 1.3], ["Flo", 1.2], ["Evan (Enhanced)", 1], ["Karen", 1.4]],
  [["Junior", 1], ["Shelley", 1.25], ["Moira", 1.35], ["Samantha", 1]],
  [["Karen", 1.26], ["Karen", 1.12], ["Sandy", 1.15], ["Reed", 1]],
  [["Moira", 1.2], ["Tessa", 1.41], ["Junior", 1.06], ["Tessa", 1]],
  [["Kathy", 1.25], ["Evan (Enhanced)", 1.5], ["Samantha", 1.26], ["Eddy", 1]],
];
/** How much each of the four varies: three kids-ish, one steadier adult; the second also leaves odd takes in. */
const FAMILY_VARY = [1, 1, 0.8, 0.5];
const VISITOR = { voice: "Rishi", factor: 1 };
/**
 * Four more families: other voices, and other lines, many of them near the name on purpose ("foamy", "roomie", "show me",
 * "only me", "home"). The rule was chosen on the six above; these then moved one number (voices.js FIRST_BACKWARDS, 0.85 to
 * 0.75), so the honest check is all ten recorded afresh, WAKE_FAMILY_SEED=1.
 */
const CHECK_FAMILIES = [
  [["Shelley (English (UK))", 1.3], ["Shelley (English (UK))", 1.45], ["Ralph", 1.4], ["Fred", 1]],
  [["Flo (English (UK))", 1.35], ["Kathy", 1.42], ["Daniel", 1.45], ["Grandma (English (US))", 1]],
  [["Rishi", 1.4], ["Samantha", 1.45], ["Junior", 1.12], ["Rocko (English (US))", 1]],
  [["Sandy (English (UK))", 1.3], ["Moira", 1.42], ["Karen", 1.33], ["Ralph", 1]],
];
/** Two of these vary even more than the six above. */
const CHECK_VARY = [1.25, 1.25, 1, 0.6];
const CHECK_VISITOR = { voice: "Moira", factor: 1 };
const CHECK_TALK = [
  "I'm heading home, does anybody need anything?", "Holly said she'd come over around noon.", "It was only me and Dad at the park.", "My roomie from college sent us a card.",
  "Homework first, then you can play outside.", "Hold on to me, it's icy out there.", "Oh, me too, I love that one.", "Who made this mess in here?",
  "How many of these do you want?", "Show me what you built today.", "Mommy, look, it's snowing!", "Tell Homer to come down for breakfast.",
  "Honey, have you seen the scissors?", "The phone is ringing, can somebody get that?", "Throw me the ball, throw me the ball!", "I know, I know, I'm hurrying.",
  "Go slow, we have lots of time.", "He won't let me have a turn.", "The home team is winning by two.", "Oh my, that is a big one.",
  "Close the door behind you, it's cold.", "So then Mia told everybody in class.", "We should go home before it gets dark.", "Nobody told me we had practice today.",
  "Is there any more of the pumpkin pie?", "Put the whole thing in the oven for an hour.", "I'll be home by five, five thirty at the latest.", "Those boots are way too small for you now.",
  "Can you roll up your sleeves first?", "Slowly, slowly, pour it in slowly.", "Do you know me, he said, and I laughed.", "Let's all go together in the big car.",
  "It's foamy, look at the bubbles!", "Don't poke me with that.", "Please hold my coat for a second.", "The show me part comes after the reading.",
  "I hope we get a snow day tomorrow.", "Our boat needs a new cover before spring.", "That was so mean, say you're sorry.", "Okay, who wants to help me stir?",
];

function familySet(index) {
  seed = 1000 + index + 100 * Number(process.env.WAKE_FAMILY_SEED ?? 0); hum = 0;
  const check = index >= FAMILIES.length, visitor = check ? CHECK_VISITOR : VISITOR;
  const people = (check ? CHECK_FAMILIES[index - FAMILIES.length] : FAMILIES[index])
    .map(([voice, factor], i) => ({ voice, factor, vary: (check ? CHECK_VARY : FAMILY_VARY)[i], odd: i === 1 }));
  const said = kind => kind.replace("name", NAME);
  // Teaching, as Settings does it: the sixth take is checked against the rest, and one that's clearly off is recorded again.
  for (const person of people) {
    const takes = [];
    for (let tries = 0; takes.length < 6 && tries < 30; tries++) {
      const odd = person.odd && tries % 6 === 3;
      const text = odd ? (rnd() < 0.5 ? `Hey ${NAME}.` : `Um, ${NAME}.`) : said(FAMILY_NAMES[tries % 4]);
      let a = pad(spoken(person, text, person.vary), 0.5, 0.4);
      if (rnd() < 0.3) a = mix(a, far(a).slice(0, a.length), 3 + rnd() * 6); // held further away: some of the room in it
      const t = V.template(teachChannel(peakTo(a, 0.2 + rnd() * 0.3)));
      if (!t) continue;
      takes.push(t);
      if (takes.length >= 6) { const out = V.oddOneOut(takes); if (out >= 0) takes.splice(out, 1); }
    }
    person.takes = takes;
  }
  // Their ordinary talk, taking turns, some of it from further off.
  const parts = [], talkLines = [];
  let length = 0;
  const lines = (check ? CHECK_TALK : TALK).map((line, i) => [line, i]);
  for (let round = 0; round < (check ? 7 : 5); round++) for (const [line, i] of lines) {
    const who = (i * 3 + round) % 5, person = people[who] ?? { ...visitor, vary: 0.5 };
    let a = spoken(person, line, 0.6 * person.vary, { warp: false });
    if (rnd() < 0.4) a = far(a);
    parts.push(peakTo(a, 0.06 + rnd() * 0.4), new Float32Array(Math.round(R * (0.15 + rnd() * 0.5))));
    talkLines.push({ line, who, from: Math.round(length / R * 100) });
    length += parts.at(-2).length + parts.at(-1).length;
  }
  const talk = join(parts);
  // The name, said to the tablet by each of them.
  const clips = [];
  const asks = ["what time is it?", "set a timer for ten minutes.", "what's for dinner?", "play some music."];
  people.forEach((person, who) => { for (let n = 0; n < 2; n++) {
    const base = pad(spoken(person, `${NAME}, ${asks[(who + n) % 4]}`, person.vary, { warp: false }), 1.2, 0.8);
    const from = Math.floor(rnd() * (talk.length - base.length));
    for (const [cond, a] of [
      ["close", peakTo(base, 0.5)], ["quiet", peakTo(base, 0.05)], ["far", peakTo(far(base), 0.12)], ["shout", peakTo(shout(base), 0.6)],
      ["music", mix(peakTo(base, 0.3), song, 0)], ["kitchen", mix(peakTo(far(far(base)), 0.04), kitchen, 3)],
      // The others talking behind them, 9 dB down.
      ["busy", mix(peakTo(base, 0.4), talk.subarray(from, from + base.length), 9)],
    ]) clips.push({ who, cond, a: heardChannel(a) });
  } });
  return { index, people, clips, talk: heardChannel(talk), talkLines };
}

/** WAKE_VOICES_DUMP=<folder>: the sounds the matcher would hear (16 kHz floats) and the takes, for trying rules without remaking them. */
function dumpSet(folder, name, people, clips, talk, talkLines = []) {
  fs.mkdirSync(folder, { recursive: true });
  const save = (file, a) => fs.writeFileSync(path.join(folder, file), Buffer.from(a.buffer, a.byteOffset, a.byteLength));
  save(`f${name}-talk.f32`, to16k(talk));
  clips.forEach((c, i) => save(`f${name}-c${i}.f32`, to16k(c.a)));
  fs.writeFileSync(path.join(folder, `f${name}.json`), JSON.stringify({ people, clips: clips.map(({ who, cond }) => ({ who, cond })), talkLines }));
}

/** The same back again. */
function loadSet(folder, index) {
  const floats = file => { const b = fs.readFileSync(path.join(folder, file)); return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); };
  const { people, clips, talkLines } = JSON.parse(fs.readFileSync(path.join(folder, `f${index}.json`), "utf8"));
  return { index, people, clips: clips.map((c, i) => ({ ...c, heard: floats(`f${index}-c${i}.f32`) })), talkHeard: floats(`f${index}-talk.f32`), talkLines };
}

/** When each taught-voice wake came (in 10 ms frames), over sound already at 16 kHz. */
function wakeTimes(Voices, people, samples) {
  const listener = new Voices.Listener(people), at = [];
  for (let off = 0; off < samples.length; off += 320) if (listener.push(samples.subarray(off, off + 320))) at.push(off / 160);
  return at;
}

if (FAMILY) {
  const only = process.env.WAKE_FAMILY_ONLY?.split(",").map(Number);
  const chosen = [...FAMILIES, ...CHECK_FAMILIES].map((_, i) => i).filter(i => !only || only.includes(i));
  const rows = new Map();
  for (const index of chosen) {
    const set = process.env.WAKE_VOICES_FROM ? loadSet(process.env.WAKE_VOICES_FROM, index) : familySet(index);
    if (process.env.WAKE_VOICES_DUMP) dumpSet(process.env.WAKE_VOICES_DUMP, String(index), set.people, set.clips, set.talk, set.talkLines);
    const talk = set.talkHeard ?? to16k(set.talk), clips = set.clips.map(c => ({ ...c, heard: c.heard ?? to16k(c.a) }));
    for (const file of VOICES_FILES) {
      const Voices = loadVoices(file), people = set.people.map(p => p.takes);
      // Counts as heard when it woke on the name itself (each clip starts with 1.2 s of room), not on what came after.
      const hit = clips.map(c => wakeTimes(Voices, people, c.heard).some(at => at >= 120 && at <= 300));
      const wrong = wakeTimes(Voices, people, talk);
      const row = { index, minutes: talk.length / 16000 / 60, falses: wrong.length, lines: wrong.map(at => set.talkLines?.findLast(l => l.from <= at)?.line).filter(Boolean), clips: clips.map((c, i) => ({ cond: c.cond, hit: hit[i] })) };
      rows.set(file, [...(rows.get(file) ?? []), row]);
    }
  }
  const summary = list => {
    const minutes = list.reduce((sum, r) => sum + r.minutes, 0), falses = list.reduce((sum, r) => sum + r.falses, 0), all = list.flatMap(r => r.clips), by = {};
    for (const c of all) { by[c.cond] ??= [0, 0]; by[c.cond][0] += c.hit ? 1 : 0; by[c.cond][1]++; }
    return `heard ${all.filter(c => c.hit).length}/${all.length}  false ${falses} in ${minutes.toFixed(0)} min (${((falses / minutes) * 60).toFixed(1)}/h) [${list.map(r => r.falses).join(" ")}]  ${Object.entries(by).map(([k, [h, n]]) => `${k} ${h}/${n}`).join("  ")}`;
  };
  for (const [file, list] of rows) {
    console.log(path.basename(path.dirname(file)) + "/" + path.basename(file));
    const checked = list.filter(r => r.index >= FAMILIES.length), picked = list.filter(r => r.index < FAMILIES.length);
    if (picked.length) console.log("  everyday lines:   ", summary(picked));
    if (checked.length) console.log("  sound-alike lines:", summary(checked));
    // Which lines did it: a few near the name, or anything at all?
    const lines = {};
    for (const line of list.flatMap(r => r.lines)) lines[line] = (lines[line] ?? 0) + 1;
    const top = Object.entries(lines).sort((a, b) => b[1] - a[1]);
    if (top.length) console.log(`  woke on ${top.length} different lines: ${top.slice(0, 6).map(([line, n]) => `${n}× "${line}"`).join("  ")}`);
  }
  process.exit(0);
}

// Recordings a parent would make: the name alone, 6 takes.
for (const k of kids) {
  k.recordings = [];
  for (const [rate, nudge] of [[160, 1.04], [185, 0.96], [210, 1.03], [175, 0.97], [200, 1.05], [190, 0.95]]) {
    // Settings keeps half a second of the room before each take (voiceTeach.ts PRE_ROLL_MS).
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
const tv = join(tvParts);
const tvAll = heardChannel(join([tv, mix(tv, song, 8)]));
const chatParts = [];
for (const k of kids.filter(x => x.taught)) for (const line of CHATTER) chatParts.push(peakTo(childlike(say(k.voice, 190, line), k.factor), 0.4), new Float32Array(R * 0.3));
const chatter = heardChannel(join(chatParts));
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
const baseFile = path.join(CLIPS, `base-${NAME.replace(/\W+/g, "_")}${CROSS ? "-cross" : ""}.json`);
const base = fs.existsSync(baseFile) ? JSON.parse(fs.readFileSync(baseFile, "utf8")) : {};
for (const [lbl, eager] of VOICES_ONLY ? [] : [["s10", false], ["eager", true]]) {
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
if (process.env.WAKE_VOICES_DUMP) {
  const kept = taught.slice(0, 8).map((k, i) => ({ voice: label(k), factor: k.factor, takes: people[i] }));
  dumpSet(process.env.WAKE_VOICES_DUMP, CROSS ? "cross-tv" : "same-tv", kept, trials.map(t => ({ who: taught.indexOf(t.kid), cond: t.cond, a: t.a })), tvAll);
  dumpSet(process.env.WAKE_VOICES_DUMP, CROSS ? "cross-kids" : "same-kids", kept, [], chatter);
  process.exit(0);
}
console.log("takes kept per kid:", taught.map((k, i) => `${label(k)} ${people[i].length}`).join(", "));
for (const slack of SLACKS) {
  const t0 = performance.now();
  const hit = trials.map(t => voiceWakes(t.a, people, slack) > 0);
  const clipsLoad = loadLine("test clips");
  const tvWakes = voiceWakes(tvAll, people, slack);
  const tvLoad = loadLine("TV");
  const falses = { tv: tvWakes, kids: voiceWakes(chatter, people, slack) };
  const kidsLoad = loadLine("taught kids' chatter");
  const secs = (trials.reduce((s, t) => s + t.a.length, 0) + tvAll.length + chatter.length) / R;
  report(`voices ×${slack} (${((performance.now() - t0) / 10 / secs).toFixed(1)}% core)`, hit, falses);
  console.log([clipsLoad, tvLoad, kidsLoad].join("\n"));
  // How close each taught kid's own voice came, per condition (median and best of fit ÷ limit; under 1 wakes).
  const ratios = {};
  trials.forEach(t => { if (!t.kid.taught) return; (ratios[t.cond] = ratios[t.cond] ?? []).push(closest(t.a, people, slack, taught.indexOf(t.kid))); });
  console.log("    fit ÷ limit, median (best): " + Object.entries(ratios).map(([c, r]) => { r.sort((a, b) => a - b); return `${c} ${r[Math.floor(r.length / 2)].toFixed(2)} (${r[0].toFixed(2)})`; }).join("  "));
  for (const b of VOICES_ONLY ? [] : ["s10", "eager"]) report(`  + listener ${b}`, hit.map((h, i) => h || base[b].hit[i]), { tv: falses.tv + base[b].falses.tv, kids: falses.kids + base[b].falses.kids });
}

// ---- 3. learned spellings: which ways of hearing the name fire on a kid's recordings ----
if (LEARN && !CROSS) {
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
