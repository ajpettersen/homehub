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
        // `raw`: the frame before the running average comes off, for the second look (see Listener).
        const raw = Float32Array.from(frame);
        if (!this.mean) this.mean = Float32Array.from(frame);
        for (let n = 0; n < DIMS; n++) { this.mean[n] = MEAN_KEEP * this.mean[n] + (1 - MEAN_KEEP) * frame[n]; frame[n] -= this.mean[n]; }
        out.push({ v: frame, raw, db: 10 * Math.log10(energy / FRAME + 1e-12) });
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

  // ---- The second look: the same sound whatever the microphone. ----
  // Taught voices never woke the real tablet (production, 2026-12-18 to -20:
  // 0 voice wakes with 4 people taught, and the guess never sure). The takes
  // are recorded in Settings on a phone or computer; the tablet hears through
  // its own microphone, behind a wooden frame, in the kitchen. The running
  // average taken off every frame (MEAN_KEEP) is mostly whatever came just
  // before the name: half a second of a quiet room on the phone, the kitchen
  // on the tablet, so the same voice came out shaped differently on each.
  // dev/wake-voices-eval.mjs WAKE_VOICES_CROSS=1 (takes through a phone's
  // microphone, clips through the tablet's at 48 kHz): heard 11 of 120 taught
  // clips, against 52 when both sides used the same microphone.
  // So a stretch that comes close (under CHECK_LOOSE times the person's limit)
  // gets a second look: the stretch and each take are compared after taking
  // off each one's own average and evening out each number's spread (as
  // speech recognisers do with a whole utterance), which leaves out the
  // microphone, the frame and the room's steady sound. The takes' numbers
  // as stored give that back exactly (rawOf), so no one has to record again.
  //
  // What the second look may wake on. At first (PR #274, 2026-12-20) it was
  // any fit under 1.2 times the person's typical fit between their own takes.
  // The next morning the owner's kitchen woke it 14 times in 13 minutes. Takes
  // that don't agree with each other (a child's, most likely) make that limit
  // so loose that ordinary talk passes: dev/wake-voices-eval.mjs
  // WAKE_VOICES_FAMILY=1 has such families, and there it woke about 900 times
  // an hour of everyday talk, and even the first look alone 19 to 32 times.
  // So how much the takes disagree no longer decides it. A stretch has to fit
  // the name clearly better than it fits the same takes played backwards: the
  // same voice and the same sounds in the wrong order, which is what other
  // talk by that person is. Ordinary talk fits both about alike (typically
  // 0.97 of it; 0.77 or less once in a hundred looks); half the time the name
  // was said, it fit at 0.67 or less. See BACKWARDS, SECOND_TAKE and
  // FIRST_BACKWARDS. On ten families recorded afresh after those were chosen,
  // everyday talk woke it 2.4 times an hour (32 by the first look alone), and
  // lines written to sound like the name ("it's foamy", "show me") 25 times
  // (112). The cost: those families' names were heard 184 times of 560,
  // against 231, mostly shouts and from across the room; tidier takes gain
  // instead (phone to tablet: 35 of 120, against 11).
  /** A stretch is looked at again when its fit is under this many times the person's limit. */
  const CHECK_LOOSE = 1.3;
  /** The second look alone wakes when its best fit is under this share of the fit of the person's takes backwards… */
  const BACKWARDS = 0.6;
  /** …and a second take of theirs fits under this too (one odd take isn't enough). Unrelated sounds fit at 2.5–3.5. */
  const SECOND_TAKE = 2.4;
  /**
   * A stretch the first look says yes to needs only this share. The first
   * look's own limits run loose too when takes disagree, so its yes isn't
   * enough by itself (on the first six families: 19 false wakes an hour
   * without this, 5 at 0.85, 1 at 0.75).
   */
  const FIRST_BACKWARDS = 0.75;
  /** For guess() only: how close counts as close for this person, in times their typical fit between their own takes… */
  const FAIR_SLACK = 1.2;
  /** …and never above this, however much the takes disagree. */
  const MAX_FAIR_LIMIT = 8;
  /** Frames of sound kept for second looks (6 s: the guess's 2.5 s plus the longest stretch). */
  const RING = 600;
  /** A second look starts this many frames before the stretch, as the first look's start is approximate. */
  const PAD = 10;
  /** Spread under this isn't evened out further (a flat number in a short take). */
  const MIN_SPREAD = 0.05;
  /**
   * The second look costs about as much as the first look over the whole
   * stretch, so it's rationed: at most one per 10 ms frame for everyone, and
   * a person's next one at least this many frames after their last (the
   * closest stretch meanwhile waits its turn rather than being dropped).
   */
  const CHECK_EVERY = 3;
  /**
   * And no more than this many a second for long: what isn't used is saved up,
   * to LOOKS_SAVED, so the name after a quiet moment gets every look it can
   * and only long talk by people whose takes disagree is held back. With 8
   * such people, talk on the same microphone took 20–30% of a Mac core
   * (60–80 looks a second); 12–13% with this. The ten eval families heard
   * exactly as many names, also said straight after 6 s of talk (20 a second
   * missed one of 400).
   */
  const LOOKS_A_SECOND = 25;
  const LOOKS_SAVED = 50;
  /**
   * A stored take back to frames before the running average came off, up to
   * one unknown constant per number (which the second look removes anyway).
   * Features keeps mean' = KEEP·mean + (1−KEEP)·frame and stores
   * frame − mean', so frame = mean_before + stored/KEEP and the average moves
   * by stored·(1−KEEP)/KEEP each frame. Rounding to 2 decimals adds well
   * under 0.01.
   */
  function rawOf(take) {
    const before = new Float64Array(DIMS);
    return take.map(stored => {
      const frame = Float64Array.from(stored, (value, n) => before[n] + value / MEAN_KEEP);
      for (let n = 0; n < DIMS; n++) before[n] += (stored[n] * (1 - MEAN_KEEP)) / MEAN_KEEP;
      return frame;
    });
  }
  /** Each number's average and spread over a stretch of frames. */
  function spreadOf(frames) {
    const mean = new Float64Array(DIMS), spread = new Float64Array(DIMS);
    for (const f of frames) for (let n = 0; n < DIMS; n++) mean[n] += f[n] / frames.length;
    for (const f of frames) for (let n = 0; n < DIMS; n++) spread[n] += (f[n] - mean[n]) ** 2 / frames.length;
    for (let n = 0; n < DIMS; n++) spread[n] = Math.sqrt(spread[n]) + MIN_SPREAD;
    return { mean, spread };
  }
  const evened = (frame, { mean, spread }) => Float64Array.from({ length: DIMS }, (_, n) => (frame[n] - mean[n]) / spread[n]);
  /** A take as the second look compares it: its own average off, its spread evened out. */
  function fairTake(take) {
    const raw = rawOf(take);
    const stats = spreadOf(raw);
    return raw.map(frame => evened(frame, stats));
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
    const m = new Matcher([{ frames: tpl }]);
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
   * Each item's `best` is its closest since reset(). About 60 frames × 12
   * numbers per template per 10 ms.
   */
  class Matcher {
    constructor(templates, people = 1) {
      this.items = templates.map(t => {
        const m = t.frames.length;
        // Two rows each, swapped every frame (nothing allocated while listening).
        return {
          frames: t.frames, loose: t.loose ?? 0, person: t.person ?? 0, best: Infinity,
          cost: new Float64Array(m).fill(Infinity), len: new Float64Array(m), nextCost: new Float64Array(m), nextLen: new Float64Array(m),
          // Which frame (this.n) each path began on, so a close stretch can be looked at again.
          start: new Float64Array(m), nextStart: new Float64Array(m),
        };
      });
      /** Frames seen (counts on through reset()). */
      this.n = 0;
      /** This frame's best fit per person (whose takes the templates are), for guessing who spoke. */
      this.personBest = new Float64Array(Math.max(1, people)).fill(Infinity);
      /** And where that best stretch began. */
      this.personStart = new Float64Array(Math.max(1, people));
      /** Stretches that just finished under their template's `loose` fit: { person, start, end, score }. */
      this.close = [];
    }
    step(frame) {
      const x = frame.v ?? frame;
      let best = Infinity;
      this.n++;
      this.close.length = 0;
      this.personBest.fill(Infinity);
      for (const item of this.items) {
        const { frames, cost, len, nextCost, nextLen, start, nextStart } = item;
        const m = frames.length;
        for (let j = 0; j < m; j++) {
          const d = distance(x, frames[j]);
          if (j === 0) { nextCost[0] = d; nextLen[0] = 1; nextStart[0] = this.n; continue; }
          // Steps: both move (diagonal), only the sound moves, only the template moves.
          let c = cost[j - 1], l = len[j - 1], from = start[j - 1];
          if (cost[j] / (len[j] + 1) < c / (l + 1)) { c = cost[j]; l = len[j]; from = start[j]; }
          if (nextCost[j - 1] / (nextLen[j - 1] + 1) < c / (l + 1)) { c = nextCost[j - 1]; l = nextLen[j - 1]; from = nextStart[j - 1]; }
          nextCost[j] = c + d;
          nextLen[j] = l + 1;
          nextStart[j] = from;
        }
        item.cost = nextCost; item.len = nextLen; item.nextCost = cost; item.nextLen = len;
        item.start = nextStart; item.nextStart = start;
        const L = nextLen[m - 1];
        // The stretch must be roughly the name's own length (0.6× to 1.8×).
        if (L >= 0.6 * m && L <= 1.8 * m) {
          const score = nextCost[m - 1] / L;
          if (score < best) best = score;
          if (score < this.personBest[item.person]) { this.personBest[item.person] = score; this.personStart[item.person] = nextStart[m - 1]; }
          if (score < item.best) item.best = score;
          if (score < item.loose) this.close.push({ person: item.person, start: nextStart[m - 1], end: this.n, score });
        }
      }
      return best;
    }
    reset() {
      for (const item of this.items) { item.cost.fill(Infinity); item.len.fill(0); item.best = Infinity; }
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
   * "Sure" needs everyone else to fit the same stretch at least this many
   * times worse than the best person (see guess() for the rest of the rule).
   * Chosen 2026-12-17 with dev/wake-speaker-eval.mjs (8 taught kid-like
   * `say` voices, the first look's fits then): at 1.15 none of the sure
   * guesses was the wrong person; at 1.05, 2 of 16 were. An untaught brother
   * or sister whose voice is very like a taught one can still come out as
   * them: teach everyone who talks to the screen.
   */
  const GUESS_MARGIN = 1.15;
  /**
   * Since 2026-12-20 the guess compares second looks (fairTake), so a voice
   * taught on a phone can be recognised on the tablet at all; and "sure"
   * needs the best fit under this share of that person's second-look limit
   * (not their first look's wake limit, as before).
   * dev/wake-speaker-eval.mjs, phone-taught and tablet-heard
   * (WAKE_SPEAKER_CROSS=1), with the rest of guess()'s rule: sure on 6 of 33
   * taught wakes at sensitivity 10 and 7 of 40 on Eager, all right, against
   * 1 before; never sure on an untaught sibling, a stranger, TV or the kids'
   * chatter. Taught and heard on the same microphone it's sure less often
   * than before (1 against 11), but no longer wrong about the untaught
   * sibling (0 against 4); without this share, 3 strangers were sure as a
   * taught kid there.
   */
  const GUESS_FIT = 0.95;
  /** What the server's speaker keys look like (an HMAC, base64url): anything else is ignored. */
  const KEY_SHAPE = /^[A-Za-z0-9_-]{16,64}$/;

  /**
   * The tablet's side: 16 kHz pieces in, true when one of the taught voices
   * just said the name. `people`: each person's templates (lists of frames).
   * A person whose recordings don't agree with each other is left out.
   * `keys`: each person's opaque key from the server, in the same order (no
   * names or ids), so a wake can say whose voice it most likely was.
   *
   * A stretch that comes within CHECK_LOOSE of a person's limit (the first
   * look) gets a second look (fairTake: the same sound whatever the
   * microphone), and only that wakes it (closeness(): clearly nearer the name
   * than the name backwards, a little less so when the first look said yes).
   */
  class Listener {
    constructor(people, slack = SLACK, keys = null) {
      /** False while the page has turned these wakes off (worker.js "voices"): push() is never true, guess() still works. */
      this.mayWake = true;
      const templates = [];
      /** Per person kept: their key (or null), wake limits and typical fits between their own takes, and their takes for the second look. */
      this.people = [];
      (Array.isArray(people) ? people : []).slice(0, MAX_PEOPLE).forEach((list, index) => {
        const own = (Array.isArray(list) ? list : []).slice(0, MAX_TAKES).filter(validTake);
        const typical = own.length >= 2 ? typicalFit(own) : null;
        const limit = own.length >= 2 ? limitFor(own, slack) : null;
        if (!limit || !Number.isFinite(limit) || !typical) return;
        const fair = own.map(fairTake);
        const fairTypical = typicalFit(fair);
        const fairLimit = fairTypical && Number.isFinite(fairTypical) ? Math.min(fairTypical * FAIR_SLACK, MAX_FAIR_LIMIT) : 0;
        const key = Array.isArray(keys) && typeof keys[index] === "string" && KEY_SHAPE.test(keys[index]) ? keys[index] : null;
        const person = this.people.length;
        // checks: the second looks of the last GUESS_WINDOW frames, as [frame, fit, start, end, first look's fit, closeness].
        // fairMatcher: the second look's matcher over their takes, made once and reset for each look; backMatchers: one for each take backwards.
        // pending: the closest close stretch not looked at again yet.
        this.people.push({
          key, limit, typical, fair, fairLimit, fairTypical: fairTypical || Infinity,
          fairMatcher: new Matcher(fair.map(frames => ({ frames }))),
          backMatchers: fair.map(frames => new Matcher([{ frames: frames.slice().reverse() }])),
          checkedAt: -Infinity, pending: null, checks: [],
        });
        for (const frames of own) templates.push({ frames, loose: limit * CHECK_LOOSE, person });
      });
      this.size = templates.length;
      this.matcher = new Matcher(templates, this.people.length);
      this.features = new Features();
      this.frames = [];
      /** The last RING frames before the running average came off, by frame number (matcher.n). */
      this.sound = new Array(RING).fill(null);
      /** The second look's frames, evened out (reused: nothing allocated per look). */
      this.evened = Array.from({ length: RING }, () => new Float64Array(DIMS));
      this.mean = new Float64Array(DIMS);
      this.spread = new Float64Array(DIMS);
      /** Second looks taken (for dev/wake-voices-eval.mjs). */
      this.looks = 0;
      /** Second looks it may still take now (LOOKS_A_SECOND). */
      this.budget = LOOKS_SAVED;
      this.peak = -120;
      this.holdOff = 0;
      // Each person's best fit per 10 ms over the last GUESS_WINDOW frames (a ring), and where that stretch began.
      const count = Math.max(1, this.people.length);
      this.recent = new Float64Array(count * GUESS_WINDOW).fill(Infinity);
      this.recentStart = new Float64Array(count * GUESS_WINDOW);
      this.recentEnd = new Float64Array(count * GUESS_WINDOW);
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
      const matcher = this.matcher;
      for (const frame of this.frames) {
        this.peak = Math.max(frame.db, this.peak - 0.3);
        matcher.step(frame);
        this.budget = Math.min(LOOKS_SAVED, this.budget + LOOKS_A_SECOND / 100);
        this.sound[matcher.n % RING] = frame.raw;
        this.recent.set(matcher.personBest.subarray(0, count), this.at * count);
        this.recentStart.set(matcher.personStart.subarray(0, count), this.at * count);
        this.recentEnd.fill(matcher.n, this.at * count, (this.at + 1) * count);
        this.at = (this.at + 1) % GUESS_WINDOW;
        if (this.holdOff > 0) { this.holdOff--; continue; }
        if (this.peak <= SPEECH_DB) continue;
        // Each person's closest close stretch waits for its second look.
        for (const close of matcher.close) {
          const person = this.people[close.person];
          if (!person.pending || close.score < person.pending.score) person.pending = close;
        }
        // One second look this frame, if there's budget: whoever waiting came closest (for their limit), CHECK_EVERY frames after their last.
        if (this.budget < 1) continue;
        let pick = -1, closest = Infinity;
        for (let p = 0; p < count; p++) {
          const person = this.people[p];
          if (!person.pending || matcher.n - person.checkedAt < CHECK_EVERY) continue;
          const ratio = person.pending.score / person.limit;
          if (ratio < closest) { closest = ratio; pick = p; }
        }
        if (pick < 0) continue;
        const person = this.people[pick];
        const { start, end, score } = person.pending;
        person.pending = null;
        person.checkedAt = matcher.n;
        this.budget--;
        const fit = this.fairFit(pick, start, end);
        // While these wakes are off it only looks for guess(), which works out its own closeness.
        const near = this.mayWake ? this.closeness(pick, start, end, score, fit, this.secondTake) : Infinity;
        while (person.checks.length && person.checks[0][0] <= matcher.n - GUESS_WINDOW) person.checks.shift();
        // [when, second-look fit, the stretch, the first look's fit of it, and how near it came to waking it]
        person.checks.push([matcher.n, fit, start, end, score, near]);
        if (this.mayWake && near < 1) {
          heard = true;
          this.heard = this.guess();
          this.reset();
        }
      }
      return heard;
    }
    /**
     * How near a looked-at stretch came to waking it: under 1 does. `first` is
     * the first look's fit, `fit` and `second` the second look's best and
     * second-best takes of person `p`. Call it right after fairFit() of the
     * same stretch. Unless `exact`, it stops as soon as the answer is no: a
     * figure of 1 or more may then be lower than the full one (or Infinity).
     */
    closeness(p, start, end, first, fit, second, exact = false) {
      if (!Number.isFinite(fit)) return Infinity;
      const saidYes = first < this.people[p].limit;
      // Two takes must agree unless the first look said yes.
      const agree = saidYes ? 0 : second / SECOND_TAKE;
      if (agree >= 1 && !exact) return Infinity;
      const share = saidYes ? FIRST_BACKWARDS : BACKWARDS;
      // One backwards take that fits this well already says it's ordinary talk.
      const back = this.backFit(p, start, end, exact ? -Infinity : fit / share);
      return Math.max(agree, fit / (back * share));
    }
    /**
     * The second look: person `p`'s takes against the stretch from frame
     * `start` to `end` (matcher.n numbers), each with its own average off and
     * its spread evened out. The best fit, or Infinity if the sound is gone;
     * `secondTake` is then the next take's.
     */
    fairFit(p, start, end) {
      this.secondTake = Infinity;
      if (!this.evenOut(start, end)) return Infinity;
      this.looks++;
      const matcher = this.people[p].fairMatcher;
      this.replay(matcher, start, end);
      let best = Infinity, second = Infinity;
      for (const { best: fit } of matcher.items) {
        if (fit < best) { second = best; best = fit; }
        else if (fit < second) second = fit;
      }
      this.secondTake = second;
      return best;
    }
    /** The same stretch (already evened out by fairFit()) against their takes backwards, one at a time until one fits under `enough`. */
    backFit(p, start, end, enough) {
      let best = Infinity;
      for (const matcher of this.people[p].backMatchers) {
        this.replay(matcher, start, end);
        best = Math.min(best, matcher.items[0].best);
        if (best <= enough) break;
      }
      return best;
    }
    replay(matcher, start, end) {
      matcher.reset();
      for (let k = start - PAD; k <= end; k++) if (this.sound[k % RING]) matcher.step(this.evened[k % RING]);
    }
    /** The stretch's frames (and PAD before it), its own average off and its spread evened out, into `evened`. False if the sound is gone. */
    evenOut(start, end) {
      const n = this.matcher.n;
      if (start < 1 || end > n || start <= n - RING + PAD || end - start < 2) return false;
      // The stretch's own average and spread (as spreadOf, without allocating).
      const { mean, spread } = this;
      mean.fill(0); spread.fill(0);
      let count = 0;
      for (let k = start; k <= end; k++) {
        const frame = this.sound[k % RING];
        if (!frame) continue;
        count++;
        for (let d = 0; d < DIMS; d++) mean[d] += frame[d];
      }
      if (count < 3) return false;
      for (let d = 0; d < DIMS; d++) mean[d] /= count;
      for (let k = start; k <= end; k++) {
        const frame = this.sound[k % RING];
        if (frame) for (let d = 0; d < DIMS; d++) spread[d] += (frame[d] - mean[d]) ** 2 / count;
      }
      for (let d = 0; d < DIMS; d++) spread[d] = Math.sqrt(spread[d]) + MIN_SPREAD;
      for (let k = start - PAD; k <= end; k++) {
        const frame = this.sound[k % RING];
        if (!frame) continue;
        const x = this.evened[k % RING];
        for (let d = 0; d < DIMS; d++) x[d] = (frame[d] - mean[d]) / spread[d];
      }
      return true;
    }
    /**
     * Whose voice said the name, from the last 2.5 s: call it when either
     * listener wakes, before reset(). Null with nobody taught. Each person's
     * closest stretch by the first look, and any looked at again meanwhile,
     * get the second look; the best person is the one whose best second look
     * fits closest. `sure` only when (2026-12-20):
     *  - that fit is under GUESS_FIT of their second-look limit,
     *  - the first look found that same stretch close (under CHECK_LOOSE of
     *    their wake limit, as a voice wake needs), and
     *  - everyone else, looked at on that same stretch, fits at least
     *    GUESS_MARGIN times worse (like with like: not their own best moment).
     * `key` is null if the server sent none. `scores` (each person's best
     * second look), `same` (each on the best person's stretch), `relative`,
     * `limits`, `firstScores` and `firstLimits` are for
     * dev/wake-speaker-eval.mjs. `fit` is the anonymous summary the tablet
     * reports with a wake turn (numbers only, never anyone's voice): how near
     * anyone's second look came to waking it (closeness(): a wake by a taught
     * voice is always under 1, but under 1 isn't always one: this also looks
     * at stretches push() never did, and works while `mayWake` is false), the
     * best person's closest first look over its limit, and how much worse the
     * next person fit the same stretch.
     */
    guess() {
      const count = this.people.length;
      if (!count) return null;
      const first = new Array(count).fill(Infinity);
      const where = new Array(count).fill(null);
      for (let f = 0; f < GUESS_WINDOW; f++) {
        for (let p = 0; p < count; p++) {
          const at = f * count + p;
          if (this.recent[at] < first[p]) { first[p] = this.recent[at]; where[p] = [this.recentStart[at], this.recentEnd[at]]; }
        }
      }
      // Each person's best second look, the stretch it was on, and the first look's fit of that stretch.
      const since = this.matcher.n - GUESS_WINDOW;
      const scores = new Array(count).fill(Infinity), stretches = new Array(count).fill(null), stretchFirst = new Array(count).fill(Infinity);
      let nearest = Infinity;
      for (let p = 0; p < count; p++) {
        if (where[p]) {
          scores[p] = this.fairFit(p, where[p][0], where[p][1]); stretches[p] = where[p]; stretchFirst[p] = first[p];
          nearest = Math.min(nearest, this.closeness(p, where[p][0], where[p][1], first[p], scores[p], this.secondTake, true));
        }
        for (const [at, fit, start, end, firstFit, near] of this.people[p].checks) {
          if (at <= since) continue;
          nearest = Math.min(nearest, near);
          if (fit < scores[p]) { scores[p] = fit; stretches[p] = [start, end]; stretchFirst[p] = firstFit; }
        }
      }
      const limits = this.people.map(person => person.fairLimit);
      const relative = scores.map((score, p) => score / this.people[p].fairTypical);
      const firstScores = first, firstLimits = this.people.map(person => person.limit);
      let best = -1;
      scores.forEach((value, p) => { if (best < 0 || value < scores[best]) best = p; });
      if (!Number.isFinite(scores[best])) return { person: -1, key: null, sure: false, scores, same: null, relative, limits, firstScores, firstLimits, fit: null };
      // Like with like: everyone on the best person's stretch.
      const [start, end] = stretches[best];
      const same = this.people.map((_, p) => this.fairFit(p, start, end));
      let second = Infinity;
      same.forEach((value, p) => { if (p !== best) second = Math.min(second, value); });
      const person = this.people[best];
      const clear = !Number.isFinite(second) || second >= same[best] * GUESS_MARGIN;
      const near = stretchFirst[best] <= person.limit * CHECK_LOOSE;
      const sure = scores[best] <= person.fairLimit * GUESS_FIT && near && clear && person.key !== null;
      // Rounded down, so under 1 always means it was close enough to wake.
      const round = value => (Number.isFinite(value) ? Math.min(99, Math.floor(value * 100 + 1e-9) / 100) : 99);
      const fit = { best: round(nearest), first: round(first[best] / person.limit), margin: round(second / same[best]) };
      return { person: best, key: person.key, sure, scores, same, relative, limits, firstScores, firstLimits, stretchFirst, fit };
    }
    reset() {
      this.matcher.reset();
      this.recent.fill(Infinity);
      for (const person of this.people) { person.checks.length = 0; person.checkedAt = -Infinity; person.pending = null; }
      this.holdOff = HOLD_OFF;
    }
  }

  root.HomeHubVoices = { Listener, SLACK, GUESS_MARGIN, GUESS_FIT, CHECK_LOOSE, CHECK_EVERY, LOOKS_A_SECOND, LOOKS_SAVED, BACKWARDS, SECOND_TAKE, FIRST_BACKWARDS, oddOneOut, RATE, DIMS, Features, template, limitFor, typicalFit, bestFit, Matcher, SPEECH_DB, rawOf, fairTake, MEAN_KEEP };
})(typeof self !== "undefined" ? self : globalThis);
