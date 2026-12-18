// Taught voices (public/kiosk-wake/voices.js): the same code turns a parent's
// recording into a template in Settings and listens for it on the tablet.
// Synthetic "words" here (harmonics shaped by vowel formants), so the test
// needs no recordings; dev/wake-voices-eval.mjs measures real speech.
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const dir = new URL("../public/kiosk-wake/", import.meta.url);
vm.runInThisContext(fs.readFileSync(new URL("voices.js", dir), "utf8"));
const V = globalThis.HomeHubVoices;
const R = 16000;
let seed = 11;
const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const vary = (x, by) => x * (1 + (rnd() * 2 - 1) * by);

/** A made-up word: [F1, F2, seconds, loudness] per sound, voiced at f0 with harmonics shaped by the formants. */
function word(sounds, { f0 = 260, change = 0.04 } = {}) {
  const pitch = vary(f0, change);
  const parts = sounds.map(([f1, f2, secs, level]) => [vary(f1, change / 2), vary(f2, change / 2), vary(secs, change * 2), level]);
  const n = Math.round(parts.reduce((s, p) => s + p[2], 0) * R);
  const out = new Float32Array(n);
  let at = 0, phase = 0;
  for (const [f1, f2, secs, level] of parts) {
    const len = Math.round(secs * R);
    for (let i = 0; i < len; i++, at++) {
      phase += (2 * Math.PI * pitch) / R;
      let v = 0;
      for (let h = 1; h * pitch < 5000; h++) {
        const f = h * pitch;
        const gain = Math.exp(-(((f - f1) / 120) ** 2)) + 0.7 * Math.exp(-(((f - f2) / 180) ** 2)) + 0.02;
        v += gain * Math.sin(h * phase);
      }
      const edge = Math.min(1, i / 160, (len - i) / 160);
      out[at] = v * level * edge * 0.05;
    }
  }
  return out;
}
const HOMIE = [[500, 900, 0.18, 1], [260, 1100, 0.09, 0.35], [300, 2300, 0.22, 1]];
const MOMMY = [[750, 1200, 0.18, 1], [260, 1100, 0.1, 0.35], [750, 1250, 0.2, 1]];
const noise = (secs, level = 0.003) => Float32Array.from({ length: Math.round(secs * R) }, () => (rnd() - 0.5) * level);
const pad = (a, before = 0.4, after = 0.4) => { const out = noise(before + after + a.length / R); out.set(a.map((x, i) => x + out[i + Math.round(before * R)]), Math.round(before * R)); return out; };
function heard(listener, samples) {
  let n = 0;
  for (let off = 0; off < samples.length; off += R / 50) if (listener.push(samples.subarray(off, off + R / 50))) n++;
  return n;
}

// Recordings → templates.
assert.equal(V.template(noise(1.5)), null, "silence is not a take");
assert.equal(V.template(pad(word([[500, 900, 0.08, 1]]), 0.3, 0.3)), null, "too short to be the name");
const takes = Array.from({ length: 6 }, () => V.template(pad(word(HOMIE))));
for (const t of takes) {
  assert.ok(t && t.length >= 25 && t.length <= 160, "a take becomes 25–160 frames");
  assert.ok(t.every(frame => frame.length === V.DIMS && frame.every(Number.isFinite)));
  assert.ok(t.every(frame => frame.every(x => Math.round(x * 100) / 100 === x)), "rounded to 2 decimals");
}

// The odd take out: a different word among the name.
assert.equal(V.oddOneOut(takes), -1, "six takes of the name agree");
const mixed = [...takes.slice(0, 5), V.template(pad(word(MOMMY)))];
assert.equal(V.oddOneOut(mixed), 5, "a different word is flagged");

// Listening.
assert.equal(new V.Listener([]).size, 0);
assert.equal(new V.Listener(null).size, 0);
assert.equal(new V.Listener([[takes[0]]]).size, 0, "one take alone can't set a limit");
assert.equal(new V.Listener([["nope", 3]]).size, 0, "garbage is ignored");
assert.equal(new V.Listener([takes.map(t => t.map(f => f.slice(1)))]).size, 0, "frames of the wrong size are ignored");
assert.equal(new V.Listener([takes.slice(0, 2).map(t => t.slice(0, 20))]).size, 0, "takes too short are ignored");
assert.equal(new V.Listener(Array.from({ length: 12 }, () => takes)).size, 8 * 6, "at most 8 people");
// Takes that disagree wildly can't make the limit loose enough to wake on anything.
const scrambled = Array.from({ length: 6 }, () => Array.from({ length: 40 }, () => Array.from({ length: 12 }, () => (rnd() - 0.5) * 120)));
assert.ok(V.limitFor(scrambled, V.SLACK) <= 20, "the limit has a ceiling");
const people = [takes];
let hits = 0;
for (let i = 0; i < 10; i++) hits += heard(new V.Listener(people), pad(word(HOMIE), 1.5, 1)) > 0 ? 1 : 0;
assert.ok(hits >= 8, `hears new takes of the name (${hits}/10)`);
let quiet = 0;
for (let i = 0; i < 10; i++) quiet += heard(new V.Listener(people), pad(word(HOMIE).map(x => x * 0.5), 1.5, 1)) > 0 ? 1 : 0;
assert.ok(quiet >= 7, `and half as loud (${quiet}/10)`);
let wrong = 0;
for (let i = 0; i < 10; i++) wrong += heard(new V.Listener(people), pad(word(MOMMY), 1.5, 1));
assert.equal(wrong, 0, "never a different word");
assert.equal(heard(new V.Listener(people), noise(30, 0.02)), 0, "never noise");
const twice = new V.Listener(people);
const quick = word(HOMIE, { change: 0 });
assert.equal(heard(twice, pad(Float32Array.from([...quick, ...noise(0.05), ...quick]), 1, 0.5)), 1, "the name twice in a row wakes once (1 s hold-off)");
assert.equal(heard(twice, pad(word(HOMIE), 1.5, 0.5)), 1, "and again later");

// A take padded with digital silence (no microphone is that quiet) still
// matches the room-noise stream the tablet hears (kiosk-tester found the
// opposite on 2026-12-13, when Settings padded takes with zeros).
const zeroPad = a => { const out = new Float32Array(a.length + 0.3 * R); out.set(a, 0.15 * R); return out; };
const padded = Array.from({ length: 6 }, () => V.template(zeroPad(pad(word(HOMIE), 0.2, 0.2))));
let zeroHits = 0;
for (let i = 0; i < 10; i++) zeroHits += heard(new V.Listener([padded]), pad(word(HOMIE), 1.5, 1)) > 0 ? 1 : 0;
assert.ok(zeroHits >= 8, `takes with digital silence around them still match (${zeroHits}/10)`);

// Who said it (a label for a grocery ask or a "remind me" reminder, never more):
// each person's opaque key from the server, "sure" only when one fits clearly best.
const KEY_A = "taught-voice-key-aaaaaaaaaaaaaaaa";
const KEY_B = "taught-voice-key-bbbbbbbbbbbbbbbb";
const shifted = (sounds, by) => sounds.map(([f1, f2, secs, level]) => [f1 * by, f2 * by, secs, level]);
const HOMIE_B = shifted(HOMIE, 1.35);
const takesB = Array.from({ length: 6 }, () => V.template(pad(word(HOMIE_B, { f0: 330 }))));
function wakeGuess(listener, samples) {
  for (let off = 0; off < samples.length; off += R / 50) if (listener.push(samples.subarray(off, off + R / 50))) return listener.heard;
  return undefined;
}
let rightA = 0, rightB = 0, sureWrong = 0, sureCount = 0;
for (let i = 0; i < 10; i++) {
  const a = wakeGuess(new V.Listener([takes, takesB], V.SLACK, [KEY_A, KEY_B]), pad(word(HOMIE), 1.5, 1));
  const b = wakeGuess(new V.Listener([takes, takesB], V.SLACK, [KEY_A, KEY_B]), pad(word(HOMIE_B, { f0: 330 }), 1.5, 1));
  if (a?.key === KEY_A) rightA++;
  if (b?.key === KEY_B) rightB++;
  for (const [guess, key] of [[a, KEY_A], [b, KEY_B]]) {
    if (guess?.sure) { sureCount++; if (guess.key !== key) sureWrong++; }
  }
}
assert.ok(rightA >= 8 && rightB >= 8, `guesses whose voice it was (${rightA}/10, ${rightB}/10)`);
assert.equal(sureWrong, 0, "never sure of the wrong person");
assert.ok(sureCount > 0, "and sure of some");
// Without keys from the server there's nothing to report; a key of the wrong shape is dropped.
const noKeys = wakeGuess(new V.Listener([takes, takesB]), pad(word(HOMIE), 1.5, 1));
assert.ok(noKeys && noKeys.key === null && noKeys.sure === false, "no key, never sure");
const badKey = wakeGuess(new V.Listener([takes, takesB], V.SLACK, ["Holden", KEY_B]), pad(word(HOMIE), 1.5, 1));
assert.ok(badKey && badKey.key === null && badKey.sure === false, "a name instead of a key is ignored");
// The keyword listener's wake asks for a guess too (guess(), then reset()).
const asked = new V.Listener([takes, takesB], V.SLACK, [KEY_A, KEY_B]);
assert.equal(asked.guess().person, -1, "nothing heard yet: nobody");
assert.ok(V.GUESS_MARGIN > 1, "sure needs a clear margin");

// The tablet runs this same file next to the keyword listener.
const worker = fs.readFileSync(new URL("worker.js", dir), "utf8");
assert.match(worker, /importScripts\(BASE \+ "voices\.js"/);
assert.match(worker, /new HomeHubVoices\.Listener\(/);
// The page gets only a key and "sure" with a wake, never scores or a person's number.
assert.match(worker, /const speaker = guess && guess\.key \? \{ key: guess\.key, sure: guess\.sure === true \} : undefined;/);
assert.ok(!/postMessage\([^)]*(?:scores|relative|person)/.test(worker), "no scores or person numbers leave the worker");
console.log("kiosk-wake-voices: ok");
