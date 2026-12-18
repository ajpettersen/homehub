// HomeHub: "taught voices" for the wall screen's wake name. A parent records
// a family member saying the name a few times in Settings; this file turns
// each recording into a short list of numbers (12 per 10 ms of sound: not a
// recording, but enough to rebuild a rough, robotic version of that word and
// to tell voices apart, so treat it as a weak voiceprint), and on the tablet compares what
// the microphone hears against them. Same code in both places, so a recording
// and the tablet measure sound the same way. Plain JavaScript, no imports:
// loaded by worker.js with importScripts, by Settings with a <script>, and by
// the tests in Node.
"use strict";
(function (root) {
  const RATE = 16000;
  const FRAME = 400; // 25 ms
  const HOP = 160; // 10 ms
  const FFT = 512;
  const BANDS = 26;
  const DIMS = 12; // cepstral coefficients 1–12 (0, the loudness, is left out)
  /** The running average taken off every frame, so a phone and the tablet's microphone sound alike (about 1 s). */
  const MEAN_KEEP = 0.99;
  const SPEECH_DB = -45;
  /** Mean square below this (about -100 dB) is digital silence, not a room. */
  const DIGITAL_SILENCE = 1e-10;

  const window = new Float32Array(FRAME);
  for (let i = 0; i < FRAME; i++) window[i] = 0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (FRAME - 1));
  const melOf = hz => 2595 * Math.log10(1 + hz / 700);
  const hzOf = mel => 700 * (Math.pow(10, mel / 2595) - 1);
  const filters = [];
  {
    const lo = melOf(80), hi = melOf(7600);
    const edges = Array.from({ length: BANDS + 2 }, (_, i) => Math.floor(((FFT + 1) * hzOf(lo + ((hi - lo) * i) / (BANDS + 1))) / RATE));
    for (let b = 0; b < BANDS; b++) {
      const [a, c, d] = [edges[b], edges[b + 1], edges[b + 2]];
      const w = new Float32Array(FFT / 2 + 1);
      for (let k = a; k < c; k++) w[k] = (k - a) / Math.max(1, c - a);
      for (let k = c; k < d; k++) w[k] = (d - k) / Math.max(1, d - c);
      filters.push(w);
    }
  }
  const dct = Array.from({ length: DIMS }, (_, n) => Float32Array.from({ length: BANDS }, (_, b) => Math.cos((Math.PI * (n + 1) * (b + 0.5)) / BANDS)));

  function fft(re, im) {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
      let bit = n >> 1;
      for (; j & bit; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
    }
    for (let len = 2; len <= n; len <<= 1) {
      const ang = (-2 * Math.PI) / len, wr = Math.cos(ang), wi = Math.sin(ang);
      for (let i = 0; i < n; i += len) {
        let cr = 1, ci = 0;
        for (let k = 0; k < len / 2; k++) {
          const a = i + k, b = a + len / 2;
          const tr = re[b] * cr - im[b] * ci, ti = re[b] * ci + im[b] * cr;
          re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
          const nr = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = nr;
        }
      }
    }
  }

  /**
   * 16 kHz samples in, one frame of 12 numbers per 10 ms out (plus its
   * loudness in dB), as the sound arrives: push() takes pieces of any length.
   */
  class Features {
    constructor() {
      this.buffer = new Float32Array(0);
      this.mean = null;
      this.prev = 0;
    }
    push(samples, out) {
      const joined = new Float32Array(this.buffer.length + samples.length);
      joined.set(this.buffer);
      joined.set(samples, this.buffer.length);
      let at = 0;
      const re = new Float32Array(FFT), im = new Float32Array(FFT);
      for (; at + FRAME <= joined.length; at += HOP) {
        re.fill(0); im.fill(0);
        let energy = 0;
        for (let i = 0; i < FRAME; i++) {
          const x = joined[at + i] - 0.97 * (i === 0 ? this.prev : joined[at + i - 1]);
          re[i] = x * window[i];
          energy += joined[at + i] * joined[at + i];
        }
        this.prev = joined[at + HOP - 1];
        // Pure digital silence (padding, a muted microphone) is skipped: no real
        // microphone is ever that quiet, and starting the running average from it
        // made a take match nothing the tablet hears (kiosk-tester, 2026-12-13).
        if (energy / FRAME < DIGITAL_SILENCE) continue;
        fft(re, im);
        const power = new Float32Array(FFT / 2 + 1);
        for (let k = 0; k <= FFT / 2; k++) power[k] = re[k] * re[k] + im[k] * im[k];
        const logs = new Float32Array(BANDS);
        for (let b = 0; b < BANDS; b++) {
          let sum = 0;
          const w = filters[b];
          for (let k = 0; k < w.length; k++) if (w[k]) sum += w[k] * power[k];
          logs[b] = Math.log(sum + 1e-8);
        }
        const frame = new Float32Array(DIMS);
        for (let n = 0; n < DIMS; n++) { let s = 0; for (let b = 0; b < BANDS; b++) s += dct[n][b] * logs[b]; frame[n] = s; }
        if (!this.mean) this.mean = Float32Array.from(frame);
        for (let n = 0; n < DIMS; n++) { this.mean[n] = MEAN_KEEP * this.mean[n] + (1 - MEAN_KEEP) * frame[n]; frame[n] -= this.mean[n]; }
        out.push({ v: frame, db: 10 * Math.log10(energy / FRAME + 1e-12) });
      }
      this.buffer = joined.slice(at);
    }
  }

  /**
   * A recording of someone saying the name → its template: the frames from
   * the first to the last loud-enough moment (at most 1.6 s), rounded to two
   * decimals. Null when there's no clear speech, or too little or too much.
   */
  function template(samples) {
    const frames = [];
    const f = new Features();
    f.push(samples, frames);
    if (frames.length < 20) return null;
    const peak = Math.max(...frames.map(x => x.db));
    if (peak < SPEECH_DB + 10) return null;
    const loud = frames.map(x => x.db > peak - 30);
    let first = loud.indexOf(true), last = loud.lastIndexOf(true);
    first = Math.max(0, first - 3); last = Math.min(frames.length - 1, last + 3);
    const n = last - first + 1;
    if (n < 25 || n > 160) return null;
    return frames.slice(first, last + 1).map(x => Array.from(x.v, v => Math.round(v * 100) / 100));
  }

  const MAX_LIMIT = 20;
  /** What the tablet accepts, whatever it's sent (the server checks the same): 8 people, 8 takes, 25–160 frames of 12 finite numbers. */
  const MAX_PEOPLE = 8, MAX_TAKES = 8, MIN_FRAMES = 25, MAX_FRAMES = 160;
  const validTake = t => Array.isArray(t) && t.length >= MIN_FRAMES && t.length <= MAX_FRAMES
    && t.every(f => Array.isArray(f) && f.length === DIMS && f.every(n => typeof n === "number" && Number.isFinite(n)));

  function distance(a, b) {
    let s = 0;
    for (let i = 0; i < DIMS; i++) { const d = a[i] - b[i]; s += d * d; }
    return Math.sqrt(s);
  }

  /**
   * How far `frames` is from the best-fitting stretch of `against` (both
   * lists of frames): the same sum the live matcher keeps, at its best moment.
   */
  function bestFit(tpl, against) {
    const m = new Matcher([{ frames: tpl, limit: Infinity }]);
    let best = Infinity;
    for (const x of against) best = Math.min(best, m.step(x));
    return best;
  }

  /**
   * Picks how close a sound has to be to wake, for one person's recordings:
   * each recording is matched against the others, and the limit sits
   * `slack` times above the typical fit. Returns one limit for all of them.
   */
  function limitFor(templates, slack) {
    const median = typicalFit(templates);
    if (median === null) return null;
    // A ceiling, so takes that disagree (noise, odd recordings) can't make it wake on anything.
    // Kid-like voices fit at 10.9–15.4 in dev/wake-voices-eval.mjs, so ×1.2 stays under it.
    return Math.round(Math.min(median * slack, MAX_LIMIT) * 1000) / 1000;
  }

  /** How well one person's recordings fit each other: the median of every take matched against every other. Null with fewer than 2. */
  function typicalFit(templates) {
    const fits = [];
    templates.forEach((tpl, i) => templates.forEach((other, j) => {
      if (i !== j) fits.push(bestFit(tpl, other));
    }));
    if (!fits.length) return null;
    fits.sort((a, b) => a - b);
    return fits[Math.floor(fits.length / 2)];
  }

  /**
   * Live matching: every template is followed at once (open-start dynamic
   * time warping, so the name may begin at any moment), and step() returns
   * the best average distance of a template that just finished, or Infinity.
   * `hit` is true when one finished under its own limit. About 60 frames ×
   * 12 numbers per template per 10 ms.
   */
  class Matcher {
    constructor(templates, people = 1) {
      this.items = templates.map(t => {
        const m = t.frames.length;
        // Two rows each, swapped every frame (nothing allocated while listening).
        return { frames: t.frames, limit: t.limit, person: t.person ?? 0, cost: new Float64Array(m).fill(Infinity), len: new Float64Array(m), nextCost: new Float64Array(m), nextLen: new Float64Array(m) };
      });
      this.hit = false;
      /** This frame's best fit per person (whose takes the templates are), for guessing who spoke. */
      this.personBest = new Float64Array(Math.max(1, people)).fill(Infinity);
    }
    step(frame) {
      const x = frame.v ?? frame;
      let best = Infinity;
      this.hit = false;
      this.personBest.fill(Infinity);
      for (const item of this.items) {
        const { frames, cost, len, nextCost, nextLen } = item;
        const m = frames.length;
        for (let j = 0; j < m; j++) {
          const d = distance(x, frames[j]);
          if (j === 0) { nextCost[0] = d; nextLen[0] = 1; continue; }
          // Steps: both move (diagonal), only the sound moves, only the template moves.
          let c = cost[j - 1], l = len[j - 1];
          if (cost[j] / (len[j] + 1) < c / (l + 1)) { c = cost[j]; l = len[j]; }
          if (nextCost[j - 1] / (nextLen[j - 1] + 1) < c / (l + 1)) { c = nextCost[j - 1]; l = nextLen[j - 1]; }
          nextCost[j] = c + d;
          nextLen[j] = l + 1;
        }
        item.cost = nextCost; item.len = nextLen; item.nextCost = cost; item.nextLen = len;
        const L = nextLen[m - 1];
        // The stretch must be roughly the name's own length (0.6× to 1.8×).
        if (L >= 0.6 * m && L <= 1.8 * m) {
          const score = nextCost[m - 1] / L;
          if (score < best) best = score;
          if (score < this.personBest[item.person]) this.personBest[item.person] = score;
          if (score < item.limit) this.hit = true;
        }
      }
      return best;
    }
    reset() {
      for (const item of this.items) { item.cost.fill(Infinity); item.len.fill(0); }
    }
  }

  /**
   * The recording least like the others, if it's clearly off (a cough, a
   * different word, someone else talking): its typical fit to the rest is
   * more than 1.6× everyone's. Its index, or -1. Settings asks for it again.
   */
  function oddOneOut(templates) {
    if (templates.length < 3) return -1;
    const own = templates.map((tpl, i) => {
      const fits = templates.filter((_, j) => j !== i).map(other => Math.min(bestFit(tpl, other), bestFit(other, tpl))).sort((a, b) => a - b);
      return fits[Math.floor(fits.length / 2)];
    });
    const all = own.slice().sort((a, b) => a - b);
    const typical = all[Math.floor(all.length / 2)];
    let worst = -1;
    own.forEach((fit, i) => { if (fit > typical * 1.6 && (worst < 0 || fit > own[worst])) worst = i; });
    return worst;
  }

  /** How far above a person's typical fit a sound may be and still wake (dev/wake-voices-eval.mjs: 1.2). */
  const SLACK = 1.2;
  /** After a wake, this many 10 ms frames are ignored (1 s). */
  const HOLD_OFF = 100;

  // ---- Who said the name (the owner's ask, 2026-12-17: "guess by voice, and
  // if they really don't know then ask"). Only a label for a grocery ask or a
  // "remind me" reminder: never used for anything that changes or unlocks
  // something. Measured with dev/wake-speaker-eval.mjs.
  /** The last 2.5 s of each person's best fit: the keyword listener wakes up to about 0.7 s after the name ends. */
  const GUESS_WINDOW = 250;
  /**
   * "Sure" only when the best person's fit is under their own wake limit and
   * the second-best person's is at least this many times worse. Measured with
   * dev/wake-speaker-eval.mjs (8 taught kid-like `say` voices, 2026-12-17):
   * at 1.15, 11 of 47 wakes by a taught voice were sure (23%), none of them
   * the wrong person, and no false wake was; at 1.05, 2 of 16 sure ones were
   * wrong. Comparing each person against their own takes' typical fit, or
   * waiting longer after a wake, did worse. An untaught brother or sister
   * whose voice is very like a taught one can still come out as them (4 of 6
   * in the same test): teach everyone who talks to the screen.
   */
  const GUESS_MARGIN = 1.15;
  /** What the server's speaker keys look like (an HMAC, base64url): anything else is ignored. */
  const KEY_SHAPE = /^[A-Za-z0-9_-]{16,64}$/;

  /**
   * The tablet's side: 16 kHz pieces in, true when one of the taught voices
   * just said the name. `people`: each person's templates (lists of frames).
   * A person whose recordings don't agree with each other is left out.
   * `keys`: each person's opaque key from the server, in the same order (no
   * names or ids), so a wake can say whose voice it most likely was.
   */
  class Listener {
    constructor(people, slack = SLACK, keys = null) {
      const templates = [];
      /** Per person kept: their key (or null), wake limit and typical fit between their own takes. */
      this.people = [];
      (Array.isArray(people) ? people : []).slice(0, MAX_PEOPLE).forEach((list, index) => {
        const own = (Array.isArray(list) ? list : []).slice(0, MAX_TAKES).filter(validTake);
        const typical = own.length >= 2 ? typicalFit(own) : null;
        const limit = own.length >= 2 ? limitFor(own, slack) : null;
        if (!limit || !Number.isFinite(limit) || !typical) return;
        const key = Array.isArray(keys) && typeof keys[index] === "string" && KEY_SHAPE.test(keys[index]) ? keys[index] : null;
        const person = this.people.length;
        this.people.push({ key, limit, typical });
        for (const frames of own) templates.push({ frames, limit, person });
      });
      this.size = templates.length;
      this.matcher = new Matcher(templates, this.people.length);
      this.features = new Features();
      this.frames = [];
      this.peak = -120;
      this.holdOff = 0;
      // Each person's best fit per 10 ms over the last GUESS_WINDOW frames (a ring).
      this.recent = new Float64Array(Math.max(1, this.people.length) * GUESS_WINDOW).fill(Infinity);
      this.at = 0;
      /** The guess taken when a taught voice woke it (push() returned true). */
      this.heard = null;
    }
    push(samples) {
      if (!this.size) return false;
      this.frames.length = 0;
      this.features.push(samples, this.frames);
      let heard = false;
      const count = this.people.length;
      for (const frame of this.frames) {
        this.peak = Math.max(frame.db, this.peak - 0.3);
        this.matcher.step(frame);
        this.recent.set(this.matcher.personBest.subarray(0, count), this.at * count);
        this.at = (this.at + 1) % GUESS_WINDOW;
        if (this.holdOff > 0) { this.holdOff--; continue; }
        if (this.matcher.hit && this.peak > SPEECH_DB) {
          heard = true;
          this.heard = this.guess();
          this.reset();
        }
      }
      return heard;
    }
    /**
     * Whose voice said the name, from the last 2.5 s: call it when either
     * listener wakes, before reset(). Null with nobody taught. `sure` only
     * when that person fits under their own wake limit and clearly better
     * than anyone else (GUESS_MARGIN); `key` is null if the server sent none.
     * `scores` (each person's best fit) and `relative` (each over their own
     * takes' typical fit) are for dev/wake-speaker-eval.mjs.
     */
    guess() {
      const count = this.people.length;
      if (!count) return null;
      const scores = new Array(count).fill(Infinity);
      for (let f = 0; f < GUESS_WINDOW; f++) {
        for (let p = 0; p < count; p++) {
          const v = this.recent[f * count + p];
          if (v < scores[p]) scores[p] = v;
        }
      }
      const relative = scores.map((score, p) => score / this.people[p].typical);
      let best = -1, second = Infinity;
      scores.forEach((value, p) => {
        if (best < 0 || value < scores[best]) { if (best >= 0) second = Math.min(second, scores[best]); best = p; }
        else second = Math.min(second, value);
      });
      if (!Number.isFinite(scores[best])) return { person: -1, key: null, sure: false, scores, relative };
      const person = this.people[best];
      const clear = !Number.isFinite(second) || second >= scores[best] * GUESS_MARGIN;
      const sure = scores[best] <= person.limit && clear && person.key !== null;
      return { person: best, key: person.key, sure, scores, relative };
    }
    reset() {
      this.matcher.reset();
      this.recent.fill(Infinity);
      this.holdOff = HOLD_OFF;
    }
  }

  root.HomeHubVoices = { Listener, SLACK, GUESS_MARGIN, oddOneOut, RATE, DIMS, Features, template, limitFor, typicalFit, bestFit, Matcher, SPEECH_DB };
})(typeof self !== "undefined" ? self : globalThis);
