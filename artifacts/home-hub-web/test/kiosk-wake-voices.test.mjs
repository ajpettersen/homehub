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
const pad = (a, before = 0.4, after = 0.4, level = 0.003) => { const out = noise(before + after + a.length / R, level); out.set(a.map((x, i) => x + out[i + Math.round(before * R)]), Math.round(before * R)); return out; };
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
/** The guess once the whole name is over, as when the keyword listener is the one that woke it (up to 0.7 s later). */
function laterGuess(listener, samples) {
  listener.mayWake = false;
  heard(listener, samples);
  return listener.guess();
}
// At a taught voice's own wake (which can come just before the name is quite over) and after the whole name.
for (const guessOf of [wakeGuess, laterGuess]) {
  let rightA = 0, rightB = 0, sureWrong = 0, sureCount = 0;
  for (let i = 0; i < 10; i++) {
    const a = guessOf(new V.Listener([takes, takesB], V.SLACK, [KEY_A, KEY_B]), pad(word(HOMIE), 1.5, 1));
    const b = guessOf(new V.Listener([takes, takesB], V.SLACK, [KEY_A, KEY_B]), pad(word(HOMIE_B, { f0: 330 }), 1.5, 1));
    if (a?.key === KEY_A) rightA++;
    if (b?.key === KEY_B) rightB++;
    for (const [guess, key] of [[a, KEY_A], [b, KEY_B]]) {
      if (guess?.sure) { sureCount++; if (guess.key !== key) sureWrong++; }
    }
  }
  assert.ok(rightA >= 8 && rightB >= 8, `guesses whose voice it was (${guessOf.name}: ${rightA}/10, ${rightB}/10)`);
  assert.equal(sureWrong, 0, "never sure of the wrong person");
  if (guessOf === laterGuess) assert.ok(sureCount > 0, "and sure of some");
}
// What "sure" rests on (2026-12-20): the best person's own second look, a stretch the
// first look found close, and everyone else looked at on that same stretch.
{
  let checked = 0;
  for (let i = 0; i < 10; i++) {
    for (const clip of [pad(word(HOMIE), 1.5, 1), pad(word(HOMIE_B, { f0: 330 }), 1.5, 1)]) {
      const listener = new V.Listener([takes, takesB], V.SLACK, [KEY_A, KEY_B]);
      const g = laterGuess(listener, clip);
      if (!g || g.person < 0) continue;
      const p = g.person, q = 1 - p;
      assert.equal(g.same.length, 2, "everyone gets a look at the best person's stretch");
      assert.ok(Math.abs(g.same[p] - g.scores[p]) < 1e-9, "the best person's score is from that stretch");
      if (!g.sure) continue;
      checked++;
      assert.ok(g.stretchFirst[p] <= g.firstLimits[p] * V.CHECK_LOOSE, "sure only from a stretch the first look called close");
      assert.ok(g.same[q] >= g.same[p] * V.GUESS_MARGIN, "and the other person fits that same stretch clearly worse");
      assert.ok(g.scores[p] <= g.limits[p] * V.GUESS_FIT);
    }
  }
  assert.ok(checked > 0, "some sure guesses to check");
  // A stretch the first look called far off is never sure, however well the second look fits.
  let farSure = 0, farHeard = 0;
  for (let i = 0; i < 10; i++) {
    const listener = new V.Listener([takes, takesB], V.SLACK, [KEY_A, KEY_B]);
    for (const person of listener.people) person.limit = 0.01;
    const g = laterGuess(listener, pad(word(HOMIE), 1.5, 1));
    if (!g) continue;
    farHeard++;
    if (g.sure) farSure++;
  }
  assert.ok(farHeard > 0);
  assert.equal(farSure, 0, "far off by the first look: never sure");
}
// The second look reuses one matcher per person: the same answer as a fresh one, and nothing carried over.
{
  const listener = new V.Listener([takes, takesB], V.SLACK, [KEY_A, KEY_B]);
  const clip = pad(word(HOMIE), 1.5, 0.2);
  for (let off = 0; off + R / 50 <= clip.length; off += R / 50) listener.push(clip.subarray(off, off + R / 50));
  const n = listener.matcher.n, start = n - 80, end = n - 5;
  const a = listener.fairFit(0, start, end);
  listener.fairFit(1, start, end);
  const b = listener.fairFit(0, start, end);
  const kept = listener.people[0].fairMatcher;
  listener.people[0].fairMatcher = new V.Matcher(listener.people[0].fair.map(frames => ({ frames })));
  const fresh = listener.fairFit(0, start, end);
  listener.people[0].fairMatcher = kept;
  assert.ok(Number.isFinite(a) && a === b && a === fresh, `the same fit every time (${a}, ${b}, ${fresh})`);
}
// Second looks are rationed: at most one per 10 ms frame, then perhaps backwards (plus a guess's own when it wakes).
{
  const listener = new V.Listener([takes, takesB, takes, takesB], V.SLACK);
  const clip = Float32Array.from([...pad(word(HOMIE), 1, 0.5), ...pad(word(MOMMY), 0.5, 0.5), ...pad(word(HOMIE_B, { f0: 330 }), 0.5, 1)]);
  const wakes = heard(listener, clip);
  assert.ok(listener.looks > 0, "some second looks happened");
  assert.ok(listener.looks <= listener.matcher.n + wakes * 2 * listener.people.length, "one a frame at most");
  assert.ok(listener.looks <= V.LOOKS_SAVED + listener.matcher.n * V.LOOKS_A_SECOND / 100 + wakes * 2 * listener.people.length, "and no more than LOOKS_A_SECOND a second for long");
  assert.ok(listener.looks <= listener.matcher.n / V.CHECK_EVERY * listener.people.length + wakes * 2 * listener.people.length, `rationed per person (${listener.looks} looks, ${listener.matcher.n} frames, ${wakes} wakes)`);
}
// What a second look may wake on (2026-12-21: the owner's kitchen woke it 14 times in 13 minutes; takes that
// disagree make a person's limit loose enough for ordinary talk).
{
  // A stretch as near to the name backwards as to the name is any talk; so is one only a single take fits.
  const listener = new V.Listener([takes], V.SLACK);
  const person = listener.people[0];
  const back = 3;
  listener.backFit = () => back;
  const near = (fit, { first = person.limit * 1.1, second = 2 } = {}) => listener.closeness(0, 1, 60, first, fit, second);
  assert.ok(near(back * V.BACKWARDS * 0.99) < 1, "clearly nearer the name than the name backwards: wakes");
  assert.ok(near(back * V.BACKWARDS * 1.01) > 1);
  assert.ok(near(1, { second: V.SECOND_TAKE }) >= 1, "one take alone never does");
  assert.ok(near(back * V.FIRST_BACKWARDS * 0.99, { first: person.limit * 0.9, second: 9 }) < 1, "the first look's yes needs less");
  assert.ok(near(back * V.FIRST_BACKWARDS * 1.01, { first: person.limit * 0.9 }) > 1, "but not nothing");
  assert.equal(near(Infinity), Infinity);
  assert.ok(V.BACKWARDS < V.FIRST_BACKWARDS && V.FIRST_BACKWARDS < 1);
  // Its backwards takes, one at a time: it stops at the first that fits this well, which can only mean no.
  {
    const asked = [];
    const quick = new V.Listener([takes], V.SLACK);
    quick.fairFit = () => 1;
    quick.replay = matcher => { matcher.items[0].best = [9, 1.5, 1, 9, 9, 9][quick.people[0].backMatchers.indexOf(matcher)]; asked.push(matcher); };
    const first = quick.people[0].limit * 1.1;
    assert.ok(quick.closeness(0, 1, 60, first, 1, 2) >= 1, "a stretch that fits a backwards take as well as the name: no");
    assert.equal(asked.length, 2, "decided by the second backwards take, the rest not looked at");
    asked.length = 0;
    assert.equal(quick.closeness(0, 1, 60, first, 1, 2, true), 1 / (1 * V.BACKWARDS), "exact: every take");
    assert.equal(asked.length, 6);
  }
  // However loose someone's limits are, neither look wakes it by itself.
  person.limit = person.fairLimit = 1e6;
  assert.ok(near(back * V.FIRST_BACKWARDS * 1.01) > 1, "a loose limit isn't a yes");
}
// Takes that don't agree at all (a different word each time) are close to nearly everything by the first look, and still don't wake it on other words.
{
  const WORDS = [HOMIE, MOMMY, [[300, 2200, 0.2, 1], [500, 1500, 0.1, 0.5], [700, 1100, 0.2, 1]], [[650, 1700, 0.25, 1], [350, 800, 0.2, 0.9]], [[400, 2000, 0.15, 1], [260, 1300, 0.1, 0.4], [600, 1000, 0.25, 1]], [[300, 700, 0.25, 1], [500, 1900, 0.2, 0.9]]];
  const loose = WORDS.map(sounds => V.template(pad(word(sounds))));
  assert.ok(loose.every(Boolean));
  const listener = new V.Listener([loose], V.SLACK);
  assert.equal(listener.people[0].limit, 20, "their limit is as loose as it gets");
  const talk = [];
  for (let i = 0; i < 150; i++) {
    const sounds = Array.from({ length: 2 + Math.floor(rnd() * 3) }, () => [260 + rnd() * 520, 700 + rnd() * 1700, 0.07 + rnd() * 0.2, 0.3 + rnd() * 0.7]);
    talk.push(...word(sounds, { f0: 180 + rnd() * 200 }), ...noise(0.05 + rnd() * 0.3));
  }
  const wakes = heard(listener, Float32Array.from(talk));
  assert.ok(listener.looks > 100, `they do come close by the first look (${listener.looks} second looks)`);
  assert.ok(wakes <= 1, `${wakes} wakes in ${(talk.length / R / 60).toFixed(1)} minutes of other words`);
}
// Turned off by the page for a while (lib/kioskWakeBurst.ts: three wakes that came to nothing):
// taught voices don't wake it, but still say whose voice it was when the keyword listener does.
{
  const listener = new V.Listener([takes, takesB], V.SLACK, [KEY_A, KEY_B]);
  listener.mayWake = false;
  // Nor does it look backwards meanwhile (what keeps the listener cheap while they're off), except for a guess.
  const backFit = listener.backFit.bind(listener);
  let backwards = 0, guessing = false;
  listener.backFit = (...args) => { if (!guessing) backwards++; return backFit(...args); };
  const guess = listener.guess.bind(listener);
  listener.guess = () => { guessing = true; try { return guess(); } finally { guessing = false; } };
  let named = 0;
  for (let i = 0; i < 5; i++) {
    assert.equal(heard(listener, pad(word(HOMIE), 1.5, 0.3)), 0, "off: never wakes it");
    if (listener.guess()?.key === KEY_A) named++;
  }
  assert.ok(named >= 4, `and still knows whose voice it was (${named}/5)`);
  assert.equal(backwards, 0, "no backwards looks while off");
  assert.ok(listener.looks > 0, "but still second looks, for the guess");
  listener.mayWake = true;
  let back = 0;
  for (let i = 0; i < 5; i++) back += heard(listener, pad(word(HOMIE), 1.5, 1)) > 0 ? 1 : 0;
  assert.ok(back >= 3, `on again: it wakes (${back}/5)`);
  assert.ok(backwards > 0, "and looks backwards again");
}
// Without keys from the server there's nothing to report; a key of the wrong shape is dropped.
const noKeys = wakeGuess(new V.Listener([takes, takesB]), pad(word(HOMIE), 1.5, 1));
assert.ok(noKeys && noKeys.key === null && noKeys.sure === false, "no key, never sure");
const badKey = wakeGuess(new V.Listener([takes, takesB], V.SLACK, ["Holden", KEY_B]), pad(word(HOMIE), 1.5, 1));
assert.ok(badKey && badKey.key === null && badKey.sure === false, "a name instead of a key is ignored");
// The keyword listener's wake asks for a guess too (guess(), then reset()).
const asked = new V.Listener([takes, takesB], V.SLACK, [KEY_A, KEY_B]);
assert.equal(asked.guess().person, -1, "nothing heard yet: nobody");
assert.ok(V.GUESS_MARGIN > 1, "sure needs a clear margin");

// Takes recorded in Settings on a phone, heard on the tablet in its frame
// (production, 2026-12-18 to -20: taught voices never woke the tablet). The
// stored numbers give back the frames before the running average came off,
// up to one constant per number (rawOf), so the second look can compare the
// sound without either microphone's colour, and nobody has to record again.
// dev/wake-voices-eval.mjs WAKE_VOICES_CROSS=1 measures it on real speech.
{
  const emaStore = raw => {
    let mean = null;
    return raw.map(frame => {
      if (!mean) mean = [...frame];
      return frame.map((x, n) => { mean[n] = V.MEAN_KEEP * mean[n] + (1 - V.MEAN_KEEP) * x; return Math.round((x - mean[n]) * 100) / 100; });
    });
  };
  const raw = Array.from({ length: 80 }, (_, t) => Array.from({ length: V.DIMS }, (_, n) => 3 * Math.sin(t / 7 + n) + (rnd() - 0.5) * 4 + n));
  const stored = emaStore(raw);
  // A take starts anywhere in the stream (where the name starts), so its running average is already under way.
  for (const from of [0, 30]) {
    const back = V.rawOf(stored.slice(from));
    const offset = raw[from].map((x, n) => x - back[0][n]);
    const worst = Math.max(...back.flatMap((frame, t) => Array.from(frame, (x, n) => Math.abs(raw[from + t][n] - offset[n] - x))));
    assert.ok(worst < 0.05, `stored numbers give the sound back up to a constant (off by ${worst.toFixed(3)})`);
  }
  // Another microphone (a constant added to each number, as a filter does) and a louder voice look the same to the second look.
  const other = emaStore([...raw.slice(0, 20).map(f => f.map(x => x + 2)), ...raw.slice(20).map(f => f.map((x, n) => 1.3 * x + 5 - n / 3))]);
  const a = V.fairTake(stored.slice(30, 70)), b = V.fairTake(other.slice(30, 70));
  const apart = Math.max(...a.flatMap((frame, t) => Array.from(frame, (x, n) => Math.abs(x - b[t][n]))));
  assert.ok(apart < 0.05, `the second look leaves the microphone out (${apart.toFixed(3)} apart)`);
}
{
  // Its own seed, so tests above can't change its clips: how well six synthetic takes agree with
  // each other varies a lot with the draw (3 to 10 of these 10 heard across seeds, the same
  // before and after the second look was rationed). Real speech: dev/wake-voices-eval.mjs.
  seed = 14;
  // A phone's microphone is thin, the tablet's in its frame muffled and humming, in a louder room.
  const phone = a => { const out = new Float32Array(a.length); for (let i = 1; i < a.length; i++) out[i] = 0.8 * (a[i] - 0.85 * a[i - 1]); return out; };
  const tablet = a => { const out = new Float32Array(a.length); let y = 0; for (let i = 0; i < a.length; i++) { y = 0.55 * y + 0.45 * a[i]; out[i] = 1.6 * y + 0.004 * Math.sin((2 * Math.PI * 120 * i) / R); } return out; };
  const onPhone = Array.from({ length: 6 }, () => V.template(phone(pad(word(HOMIE), 0.5, 0.3))));
  let woke = 0;
  for (let i = 0; i < 10; i++) {
    const listener = new V.Listener([onPhone], V.SLACK, [KEY_A]);
    if (heard(listener, tablet(pad(word(HOMIE), 1.5, 1, 0.006))) === 0) continue;
    woke++;
    const { fit } = listener.heard;
    assert.ok(fit && [fit.best, fit.first, fit.margin].every(x => Number.isFinite(x) && x >= 0 && x <= 99 && Math.floor(x * 100 + 1e-9) / 100 === x), "a wake's fit is three ratios, rounded down");
    assert.ok(fit.best < 1, `a wake by a taught voice is always under 1 (${JSON.stringify(fit)})`);
  }
  assert.ok(woke >= 7, `hears the name taught on another microphone (${woke}/10)`);
  let wrongThere = 0;
  for (let i = 0; i < 10; i++) wrongThere += heard(new V.Listener([onPhone]), tablet(pad(word(MOMMY), 1.5, 1, 0.006)));
  assert.equal(wrongThere, 0, "and still never a different word");
  assert.equal(heard(new V.Listener([onPhone]), tablet(noise(30, 0.02))), 0, "or noise");
  assert.ok(V.CHECK_LOOSE > 1 && V.CHECK_LOOSE <= 1.3, "only close stretches get a second look");
}

// The tablet runs this same file next to the keyword listener.
const worker = fs.readFileSync(new URL("worker.js", dir), "utf8");
assert.match(worker, /importScripts\(BASE \+ "voices\.js" \+ self\.location\.search/, "with the page's version, never a day-old cached copy");
for (const file of ["../src/components/kiosk/KioskWake.tsx", "../src/lib/voiceTeach.ts"]) {
  const page = fs.readFileSync(new URL(file, import.meta.url), "utf8");
  assert.ok(!/\$\{ASSET_BASE\}[\w-]+\.js`/.test(page), `${file} asks for the listening files by version`);
}
assert.match(worker, /new HomeHubVoices\.Listener\(/);
// The page gets only a key and "sure" with a wake, never scores or a person's number.
assert.match(worker, /const speaker = guess && guess\.key \? \{ key: guess\.key, sure: guess\.sure === true \} : undefined;/);
// And for the server log, three ratios: how close the voices came, never whose.
assert.match(worker, /const voiceFit = guess && guess\.fit \? \{ best: guess\.fit\.best, first: guess\.fit\.first, margin: guess\.fit\.margin \} : undefined;/);
assert.ok(!/postMessage\([^)]*(?:scores|relative|person)/.test(worker), "no scores or person numbers leave the worker");
// The page's word on whether taught voices may wake it reaches the listener, at the start and later.
assert.match(worker, /listener\.mayWake = !voicesOff;/);
assert.match(worker, /voicesOff = message\.voicesOff === true;\s*buildVoices\(/);
assert.match(worker, /message\.type === "voices"\) \{\s*voicesOff = message\.off === true;\s*if \(voices\) voices\.mayWake = !voicesOff;/);
console.log("kiosk-wake-voices: ok");
