// How long after someone stops talking the wall screen has their words:
// runs the screen's own end-of-turn rules (src/lib/kioskTurnListener.ts, the
// same TurnListener KioskVoice uses: the speech gate, the asker's level, live
// segments, the busy cut) over tablet-shaped clips made with macOS `say`
// (48 kHz, room hum, a quieter far version, some with a pause mid-sentence the
// way wake turns often have one), with transcription taking as long as it did
// on the tablet (production logs, 2026-12-13: about 1 s plus 0.15 s per second
// of audio). Nothing is sent anywhere.
//
//   node dev/voice-turn-sim.mjs [tries…]     e.g. node dev/voice-turn-sim.mjs 1 2
//   SIM_BASE_MS=4000 node dev/voice-turn-sim.mjs 1 2   (OpenAI having a slow moment)
//   SIM_UPLINK_KBPS=45 SIM_FORMAT=wav|opus node dev/voice-turn-sim.mjs 1 2   (the upload too)
//   SIM_CHECK_MS=250 …   (another early-try wait than the screen's)
//   SIM_LIVE=1 node dev/voice-turn-sim.mjs   (live transcription, src/lib/kioskLiveTurn.ts: a segment
//     committed at each pause, back after a time drawn from OpenAI's measured commit → text times;
//     SIM_LIVE_FINISHED_MS overrides LIVE_FINISHED_QUIET_MS, SIM_LIVE_HOP_MS the screen ↔ server hop)
// 2026-12-17, opus over 45 KB/s, words in hand after speech ends (median, 90%), pauses 0 / 0.5 / 0.9 s:
// clips with gpt-transcribe (SIM_BASE_MS=600, its measured median) 1335/1513, 1369/1670, 1127/1657 ms,
// cut short 7, 12, 34 of 80, 1.05–1.51 transcriptions a turn; live 912/1173, 904/1117, 833/1125 ms,
// cut short 7, 13, 35, no clip transcriptions.
//   SIM_BUSY=1   (a busy kitchen: others keep talking all through the turn ("during"), or starting just
//     after the request ("after"), at SIM_BUSY_DB (default -6 and -12) against the one who asked; reports
//     how many turns got exactly the request ("clean"), lost some of it, took others' words too, or ran
//     to the 10 s cap.)
//     SIM_ROOM=turns (default: two people taking turns) | babble (two or three kids talking at once, all
//       the time, each at SIM_BUSY_DB; SIM_BABBLE=2|3, default both)
//     SIM_KIND=wake (default) | tap (they start 0.3–1 s after the tap) | follow (a follow-up answer,
//       0.5–1.5 s into the window, with the rule's carried level from the turn before) | nobody (a
//       follow-up window nobody meant: only the room talks) | all
//     SIM_RULES=main   the rules on main before 2026-12-23 (asker gate and busy cut on wake turns only)
//     SIM_SURE, SIM_BUSY_CUT_MS, SIM_CARRY=0|1, SIM_OPEN_SHARE, SIM_DONE=wake,tap|none,
//       SIM_DONE_OVER_MS, SIM_DONE_AFTER_MS   (try other values of the TurnRules)
//   SIM_TAIL_DB=-6   (what's said after a mid-sentence pause comes out 6 dB quieter: the asker's own
//     words that a busy-room rule could take for someone else's; reports how many get cut short)
//   SIM_CARRY_DB=6   (a follow-up said 6 dB quieter than the turn before it: they stepped back)
//   SIM_DEBUG=1      (one JSON line per turn: why and when it ended, the words, the segments)
//   SIM_BUSY=1 SIM_LEAD=1   (busy turns that start with a filler or the name and a pause, "Okay." …
//     "what's the weather tomorrow", plus one- and two-word commands)
// 2026-12-23, SIM_LIVE=1 SIM_BUSY=1, wake, tap and follow-up turns, both rooms, -6 and -12 dB (2,880 turns):
// ran to the 10 s cap 1,099 with main's rules → 131 with the screen's, request cut short 138 → 155; taps
// with others taking turns: cap 40 of 80 in every case → 0–4, words after the request median 7.1–7.3 s →
// 1.0–2.8 s. Hardest left: two or three kids at about the asker's level the whole time (cap 14–23 of 80).
// 2026-12-14, SIM_BASE_MS=450 opus over 45 KB/s: the early try at 250 ms instead of 350 had the words
// ~110 ms sooner but cut twice as many turns short (15 against 7 of 80), so it stays at 350.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { EARLY_CHECK_MS as CHECK_MS, EARLY_MIN_SPEECH_MS, askerGate, turnEnd } from "../src/lib/kioskTurn.ts";
import { LIVE_FINISHED_QUIET_MS, LIVE_HEDGE_MS, LiveTurn } from "../src/lib/kioskLiveTurn.ts";
import { TURN_RULES, TurnListener } from "../src/lib/kioskTurnListener.ts";
const EARLY_CHECK_MS = Number(process.env.SIM_CHECK_MS ?? CHECK_MS);

const R = 48000;
const CHUNK_MS = 20;
const MAX_RECORD_MS = 10_000;
const BUSY = process.env.SIM_BUSY === "1";
const BUSY_DBS = (process.env.SIM_BUSY_DB ?? "-6,-12").split(",").map(Number);
const ROOM = process.env.SIM_ROOM ?? "turns";
const BABBLE_SIZES = (process.env.SIM_BABBLE ?? "2,3").split(",").map(Number);
const KINDS = process.env.SIM_KIND === "all" ? ["wake", "tap", "follow", "nobody"] : (process.env.SIM_KIND ?? "wake").split(",");
const LEAD = process.env.SIM_LEAD === "1";
/** main's rules before 2026-12-23: only wake turns follow the asker's level or get the busy cut. */
const MAIN_RULES = { ...TURN_RULES, askerKinds: ["wake"], busyKinds: ["wake"], busyCutMs: 2_500, doneKinds: [], carryAsker: false, openShare: 0 };
/** Rules to run: the screen's (default), or main's for comparison. */
const RULES = process.env.SIM_RULES === "main" ? MAIN_RULES : {
  ...TURN_RULES,
  // Try other values: SIM_SURE=0.4, SIM_BUSY_CUT_MS=2000, SIM_CARRY=0, SIM_DONE=wake,tap (or "none").
  sureShare: Number(process.env.SIM_SURE ?? TURN_RULES.sureShare),
  busyCutMs: Number(process.env.SIM_BUSY_CUT_MS ?? TURN_RULES.busyCutMs),
  carryAsker: process.env.SIM_CARRY ? process.env.SIM_CARRY === "1" : TURN_RULES.carryAsker,
  doneOverMs: Number(process.env.SIM_DONE_OVER_MS ?? TURN_RULES.doneOverMs),
  openShare: Number(process.env.SIM_OPEN_SHARE ?? TURN_RULES.openShare),
  doneAfterMs: Number(process.env.SIM_DONE_AFTER_MS ?? TURN_RULES.doneAfterMs),
  doneKinds: process.env.SIM_DONE ? (process.env.SIM_DONE === "none" ? [] : process.env.SIM_DONE.split(",")) : TURN_RULES.doneKinds,
};
const NO_SPEECH = { wake: 4_000, tap: 6_000, follow: 4_500, nobody: 4_500 };
const TAIL_DB = Number(process.env.SIM_TAIL_DB ?? 0);
// SIM_CARRY_DB=6: the turn before was said 6 dB louder (closer to the tablet) than the follow-up.
const CARRY_DB = Number(process.env.SIM_CARRY_DB ?? 0);
// SIM_LEAD: a filler or the name, a pause, then the request; and short commands.
const LEAD_ASKS = [
  ["okay", "what's the weather tomorrow"], ["hey Homie", "set a timer for ten minutes"], ["so", "what's for dinner tonight"],
  ["yes", "turn the music down"], ["um", "how many points does Emma have"], ["stop"], ["pause"], ["next song"],
];
// A follow-up answer after a reply ("Which room?", "Who's asking?", "what about tomorrow").
const FOLLOW_ASKS = [
  ["the kitchen"], ["what about tomorrow"], ["make it fifteen minutes"], ["Holden"], ["yes please"],
  ["and one for twenty minutes for the rice"], ["no the other one"], ["how about Saturday"],
];
// Other people in the kitchen, talking to each other.
const CHATTER = [
  "can you pass me the salt", "did you finish your homework yet", "I think the game starts at seven",
  "where did you put my shoes", "no I already did the dishes", "we should call grandma this weekend",
  "is there any more of that bread", "my soccer practice got moved", "who left the door open",
  "I can't find the remote anywhere", "that's mine give it back", "mom said I could have the last one",
  "look at this drawing I made", "can we go outside after dinner", "he took my spot on the couch",
];
const OTHERS = ["Kathy", "Fred", "Ralph"];
// Kids at once: macOS's Junior plus grown-up voices raised a few semitones (resampled: higher and quicker).
const KIDS = [["Junior", 0], ["Kathy", 5], ["Fred", 8], ["Ralph", 7]];
const SILENCE_STOP_MS = 800, EARLY_SILENCE_STOP_MS = 1200, EARLY_SPEECH_MS = 1200, UNFINISHED_SILENCE_MS = 1600;
// SIM_BASE_MS: OpenAI's fixed part (about 1000 ms usually; 4000 for a slow moment like 2026-12-13 21:00).
const transcribeMs = seconds => Number(process.env.SIM_BASE_MS ?? 1000) + 150 * seconds;
// The upload, one at a time over the tablet's Wi-Fi uplink (SIM_UPLINK_KBPS, kilobytes a second;
// about 45 on 2026-12-13, from a 165 KB early try still arriving 3.9 s after it was sent).
// SIM_FORMAT: wav (16 kHz 16-bit, 32 KB a second of sound) or opus (about 2.9 KB a second, measured in Chrome).
const UPLINK = Number(process.env.SIM_UPLINK_KBPS ?? 0);
const KB_PER_S = (process.env.SIM_FORMAT ?? "wav") === "opus" ? 2.9 : 32;
const uploadMs = seconds => (UPLINK ? ((seconds * KB_PER_S) / UPLINK) * 1000 : 0);
const CLIPS = path.join(path.dirname(new URL(import.meta.url).pathname), ".wake-eval-clips");
fs.mkdirSync(CLIPS, { recursive: true });

function say(voice, text) {
  const f = path.join(CLIPS, `turn-${voice}-${R}-${text.replace(/\W+/g, "_").slice(0, 50)}.wav`);
  if (!fs.existsSync(f)) execFileSync("say", ["-v", voice, "-o", f, `--data-format=LEI16@${R}`, text]);
  const b = fs.readFileSync(f); let at = 12;
  while (at < b.length) {
    const id = b.toString("ascii", at, at + 4), l = b.readUInt32LE(at + 4);
    if (id === "data") { const out = new Float32Array(l / 2); for (let i = 0; i < out.length; i++) out[i] = b.readInt16LE(at + 8 + i * 2) / 32768; return out; }
    at += 8 + l + (l % 2);
  }
  throw new Error(`no audio in ${f}`);
}
/** A voice raised `semitones` by resampling (higher and a little quicker, like a child). */
function raised(a, semitones) {
  if (!semitones) return a;
  const f = Math.pow(2, semitones / 12); const out = new Float32Array(Math.floor(a.length / f));
  for (let i = 0; i < out.length; i++) { const x = i * f, j = Math.floor(x), k = x - j; out[i] = a[j] * (1 - k) + (a[j + 1] ?? 0) * k; }
  return out;
}
const silence = s => new Float32Array(Math.round(s * R));
const join = parts => { const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };
let seed = 3; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
const peakOf = a => { let peak = 0; for (const x of a) peak = Math.max(peak, Math.abs(x)); return peak; };

// What was asked, in pieces: a pause between pieces is the person stopping to think.
const ASKS = [
  ["what's the weather tomorrow"],
  ["set a timer for ten minutes"],
  ["play some Taylor Swift", "in the kitchen"],
  ["what's on the calendar", "for Saturday"],
  ["remind me to take out the trash", "at seven"],
  ["how many points", "does Emma have"],
  ["turn the music down"],
  ["what's for dinner", "tonight"],
];
const VOICES = ["Samantha", "Daniel", "Karen", "Reed", "Shelley"];

// Live transcription: gpt-live-transcribe's commit → text times (ms, delay "low"), from
// test:voice-live-transcribe-live against OpenAI on 2026-12-17 (18 segments).
const LIVE_COMMIT_MS = [475, 671, 687, 454, 437, 704, 723, 456, 483, 462, 459, 451, 467, 758, 473, 507, 469, 481];
const LIVE = process.env.SIM_LIVE === "1";
const LIVE_FINISHED_MS = Number(process.env.SIM_LIVE_FINISHED_MS ?? LIVE_FINISHED_QUIET_MS);
// The screen → server → OpenAI hop for a commit, and the text back (two Wi-Fi + Railway legs).
const LIVE_HOP_MS = Number(process.env.SIM_LIVE_HOP_MS ?? 80);
const PAUSES = [0, 0.5, 0.9];

/** Where the words in a `say` clip really start and stop (it pads its files with quiet), in samples. */
function spoken(a) { const peak = peakOf(a); let first = -1, last = 0; for (let i = 0; i < a.length; i++) if (Math.abs(a[i]) > peak * 0.05) { if (first < 0) first = i; last = i; } return { first: Math.max(0, first), last }; }
/**
 * Others talking from `from` seconds to the end of the clip (`length` samples), peaking at `level`:
 * the sound, and each line's end (with `other: true`) for the "text so far".
 * turns: two voices taking turns. babble: `size` kids each talking on and off, all at once.
 */
function chatter(voice, from, length, level, room) {
  const out = new Float32Array(length); const ends = [];
  const streams = room.type === "babble"
    ? KIDS.slice(0, room.size).map(([kid, semitones], i) => ({ voices: [[kid, semitones]], at: Math.round((from + rnd() * 0.8) * R), n: i * 5 }))
    : [{ voices: OTHERS.filter(v => v !== voice).slice(0, 2).map(v => [v, 0]), at: Math.round(from * R), n: 0 }];
  for (const stream of streams) {
    let { at, n } = stream;
    while (at < length) {
      const [name, semitones] = stream.voices[n % stream.voices.length];
      const a = raised(say(name, CHATTER[n % CHATTER.length]), semitones); const peak = peakOf(a);
      for (let i = 0; i < a.length && at + i < length; i++) out[at + i] += (a[i] / peak) * level;
      ends.push({ at: (at + spoken(a).last) / R, words: CHATTER[n % CHATTER.length], other: true });
      at += a.length + Math.round((room.type === "babble" ? 0.05 + rnd() * 0.25 : 0.15 + rnd() * 0.25) * R); n++;
    }
  }
  return { out, ends };
}

/**
 * The asker's level as the turn before left it (follow-ups carry it): their own request,
 * alone, through the same gates.
 */
function carriedLevel(voice, level) {
  const a = say(voice, "what's the weather tomorrow"); const peak = peakOf(a);
  const listener = new TurnListener({ kind: "wake", startedAt: 0, noSpeechMs: 6_000, rules: RULES });
  let hum = 0;
  for (let off = 0, t = 0; off < a.length; off += (R * CHUNK_MS) / 1000, t += CHUNK_MS) {
    let sum = 0, n = 0;
    for (let i = off; i < Math.min(a.length, off + (R * CHUNK_MS) / 1000); i++) { hum = hum * 0.97 + (rnd() - 0.5) * 0.03; const x = (a[i] * level) / peak + hum * 0.018; sum += x * x; n++; }
    listener.hear(Math.sqrt(sum / n), CHUNK_MS, t + CHUNK_MS, t + CHUNK_MS);
  }
  return listener.askerLevel();
}

/** The case being run, for SIM_DEBUG lines. */
let currentCase = "";
function simulate(pieces, voice, pauseS, level, maxTries, busy = null, kind = "wake") {
  currentCase = [kind, voice, pieces.join("/"), pauseS, level, busy ? `${busy.when} ${busy.db}` : "quiet"].join("|");
  // Each piece, and when it ends (seconds into the clip), so the "text so far" is known.
  // A tap: they start a moment after tapping. A follow-up: a moment into the window. Nobody: no one asks.
  const lead = kind === "tap" ? 0.3 + rnd() * 0.7 : kind === "follow" ? 0.5 + rnd() : 0.15;
  const parts = [silence(lead)]; const ends = []; let t = lead;
  if (kind !== "nobody") pieces.forEach((words, i) => {
    if (i > 0) { parts.push(silence(pauseS)); t += pauseS; }
    // SIM_TAIL_DB: what's said after the pause comes out quieter (they turned away, or trailed off).
    const a = say(voice, words).map(x => (i > 0 ? x * Math.pow(10, TAIL_DB / 20) : x)); parts.push(a);
    const { first, last } = spoken(a);
    ends.push({ start: t + first / R, at: t + last / R, words }); t += a.length / R;
  });
  parts.push(silence(busy ? 11 : 3));
  let clip = join(parts);
  const peak = kind === "nobody" ? 1 : peakOf(clip);
  let hum = 0;
  clip = clip.map(x => { hum = hum * 0.97 + (rnd() - 0.5) * 0.03; return x * level / peak + hum * 0.018; });
  const request = ends.slice();
  if (busy) {
    // "during": the room was already talking when the turn began; "after": they start just after the request.
    const from = busy.when === "during" || kind === "nobody" ? 0 : ends[ends.length - 1].at + 0.3;
    const room = chatter(voice, from, clip.length, level * Math.pow(10, busy.db / 20), busy.room);
    for (let i = 0; i < clip.length; i++) clip[i] += room.out[i];
    ends.push(...room.ends);
    ends.sort((a, b) => a.at - b.at);
  }
  const asked = request.map(e => e.words).join(" ");
  // What a transcript of these words is: the request alone, some of it missing, or others' words in it.
  const judge = text => ({ whole: text === asked, missing: request.some(e => !text.includes(e.words)), chatter: ends.some(e => e.other && text.includes(e.words)) });
  const followKind = kind === "follow" || kind === "nobody";
  const options = { kind: followKind ? "followUp" : kind, noSpeechMs: NO_SPEECH[kind], rules: RULES, askerLevel: followKind ? carriedLevel(voice, level * Math.pow(10, CARRY_DB / 20)) : undefined };

  if (LIVE) return simulateLive(clip, ends, request, judge, options, kind);
  const listener = new TurnListener({ ...options, startedAt: 0 });
  let tries = 0, early = null, endedAt = null, why = null;
  // When the uplink is free again (an upload in progress holds it; a dropped try frees it).
  let linkFreeAt = 0;
  const size = (R * CHUNK_MS) / 1000;
  for (let off = 0, now = 0; off < clip.length; off += size, now += CHUNK_MS) {
    const chunk = clip.subarray(off, off + size); let sum = 0; for (const x of chunk) sum += x * x;
    const at = now + CHUNK_MS;
    if (at >= MAX_RECORD_MS) { endedAt = at; why = "cap"; break; }
    const heard = listener.hear(Math.sqrt(sum / chunk.length), CHUNK_MS, at, at);
    // Talking again: what was sent early isn't the whole thing.
    if (heard.again && early) { linkFreeAt = Math.min(linkFreeAt, at); early = null; listener.quietOverride = 0; }
    if (heard.end) { endedAt = at; why = heard.end; break; }
    if (!listener.speechSeen) continue;
    // An early try's answer arriving: maybe end the turn now, or wait longer.
    if (early && !early.read && at >= early.readyAt) {
      early.read = true;
      const end = turnEnd(early.text);
      if (end === "finished") { endedAt = at; why = "early"; break; }
      if (end === "unfinished") listener.quietOverride = UNFINISHED_SILENCE_MS;
    }
    if (!early && tries < maxTries && at - listener.lastLoud >= EARLY_CHECK_MS && listener.lastLoud - listener.firstLoud >= EARLY_MIN_SPEECH_MS) {
      tries++;
      // The clip so far: everything up to now.
      const spokenS = at / 1000;
      const sent = Math.max(at, linkFreeAt) + uploadMs(spokenS);
      linkFreeAt = sent;
      early = { lastLoud: listener.lastLoud, readyAt: sent + transcribeMs(spokenS), read: false, text: ends.filter(e => e.at <= spokenS).map(e => e.words).join(" ") };
    }
  }
  if (endedAt === null) return null;
  if (!listener.speechSeen) return { sent: false, endedAt, why, capped: false };
  const speechEnd = (request.length ? request[request.length - 1].at : 0) * 1000;
  const kept = early && early.lastLoud === listener.lastLoud;
  // A try that wasn't kept is cancelled when the turn ends, but its upload may already hold the link.
  if (!kept && early) linkFreeAt = Math.min(linkFreeAt, endedAt);
  const wordsAt = kept ? Math.max(endedAt, early.readyAt) : Math.max(endedAt, linkFreeAt) + uploadMs(endedAt / 1000) + transcribeMs(endedAt / 1000);
  // Cut short: the words used aren't everything that was asked (an early try's
  // text, or a turn that ended in a mid-sentence pause before the rest was said).
  const saidBy = ms => ends.filter(e => e.at * 1000 <= ms).map(e => e.words).join(" ");
  const text = kept ? early.text : saidBy(endedAt);
  return { sent: true, wait: wordsAt - speechEnd, calls: tries + (kept ? 0 : 1), ...judge(text), capped: why === "cap", endedAt, why };
}

// The same clip with live transcription: KioskVoice's live rules (no early tries while it works).
function simulateLive(clip, ends, request, judge, options, kind) {
  const segments = []; // { n, from, to, readyAt }
  let lastCommitAt = 0;
  let now = 0;
  let splits = 0;
  /** Where the live audio begins (a follow-up's from half a second before its talking). */
  let liveStart = 0;
  const turn = new LiveTurn(n => {
    segments.push({ n, from: lastCommitAt, to: now, readyAt: now + LIVE_HOP_MS + LIVE_COMMIT_MS[Math.floor(rnd() * LIVE_COMMIT_MS.length)] });
    // A commit in the middle of the request's own words splits a word or phrase between segments.
    if (request.some(e => now / 1000 > e.start + 0.05 && now / 1000 < e.at - 0.05)) splits++;
    lastCommitAt = now;
  });
  const listener = new TurnListener({ ...options, startedAt: 0, live: turn, finishedQuietMs: LIVE_FINISHED_MS });
  const deliver = at => {
    for (const segment of segments) {
      if (segment.delivered || segment.readyAt > at) continue;
      segment.delivered = true;
      turn.segment(segment.n, ends.filter(e => e.at * 1000 > segment.from && e.at * 1000 <= segment.to).map(e => e.words).join(" "));
    }
  };
  let endedAt = null, why = null;
  const size = (R * CHUNK_MS) / 1000;
  for (let off = 0, t = 0; off < clip.length; off += size, t += CHUNK_MS) {
    const chunk = clip.subarray(off, off + size); let sum = 0; for (const x of chunk) sum += x * x;
    const at = t + CHUNK_MS;
    now = at;
    deliver(at);
    if (at >= MAX_RECORD_MS) { endedAt = at; why = "cap"; break; }
    const heard = listener.hear(Math.sqrt(sum / chunk.length), CHUNK_MS, at, at);
    // Live audio starts when someone is first heard: a follow-up's from half a second before its talking.
    if (heard.started && options.kind === "followUp") lastCommitAt = liveStart = Math.max(0, listener.loudRunFrom - 500);
    if (heard.end) { endedAt = at; why = heard.end; break; }
  }
  if (endedAt === null) return null;
  const base = { endedAt, why, capped: why === "cap", segments: segments.length, splits, liveMs: listener.speechSeen ? endedAt - liveStart : 0 };
  if (!listener.speechSeen) {
    if (process.env.SIM_DEBUG) console.log(JSON.stringify({ id: currentCase, why, endedAt, text: null, asked: request.map(e => e.words).join(" "), peak: peakOf(clip) }));
    return { ...base, sent: false };
  }
  const speechEnd = (request.length ? request[request.length - 1].at : endedAt / 1000) * 1000;
  if (why === "busy" || why === "askerDone") {
    // The words are already in hand: the request's segments, nothing more is waited for.
    if (process.env.SIM_DEBUG) console.log(JSON.stringify({ id: currentCase, why, endedAt, text: listener.busyText, asked: request.map(e => e.words).join(" "), segments: segments.map(s => [s.from, s.to]) }));
    return { ...base, sent: true, wait: endedAt - speechEnd, calls: 0, ...judge(listener.busyText), busy: why === "busy", done: why === "askerDone" };
  }
  now = endedAt;
  turn.finish();
  const liveReady = Math.max(endedAt, ...segments.map(segment => segment.readyAt));
  // Slow last segment: the clip is sent too, and the first answer wins.
  const clipReady = endedAt + LIVE_HEDGE_MS + uploadMs(endedAt / 1000) + transcribeMs(endedAt / 1000);
  const hedged = liveReady > endedAt + LIVE_HEDGE_MS;
  const wordsAt = Math.min(liveReady, hedged ? clipReady : Infinity);
  for (const segment of segments) segment.readyAt = -Infinity;
  deliver(Infinity);
  const text = liveReady <= clipReady ? turn.words() : ends.filter(e => e.at * 1000 <= endedAt).map(e => e.words).join(" ");
  if (process.env.SIM_DEBUG) console.log(JSON.stringify({ id: currentCase, why, endedAt, text, asked: request.map(e => e.words).join(" "), segments: segments.map(s => [s.from, s.to]) }));
  return { ...base, sent: true, wait: wordsAt - speechEnd, calls: hedged ? 1 : 0, ...judge(text) };
}

const q = (list, p) => (list.length ? Math.round(list[Math.min(list.length - 1, Math.floor(p * list.length))]) : NaN);
const rulesName = RULES === MAIN_RULES ? "main's rules" : "screen's rules";
const triesList = process.argv.slice(2).map(Number).filter(Boolean);
if (BUSY) {
  const rooms = ROOM === "babble" ? BABBLE_SIZES.map(size => ({ type: "babble", size })) : [{ type: "turns" }];
  for (const kind of KINDS) for (const room of rooms) for (const maxTries of LIVE ? [0] : triesList.length ? triesList : [2]) for (const when of kind === "nobody" ? ["during"] : ["during", "after"]) for (const db of BUSY_DBS) {
    const waits = [], lengths = [], live = []; let n = 0, whole = 0, missing = 0, mixed = 0, capped = 0, cut = 0, done = 0, sent = 0, splits = 0;
    const asks = kind === "follow" || kind === "nobody" ? FOLLOW_ASKS : LEAD ? LEAD_ASKS : ASKS;
    for (const voice of VOICES) for (const pieces of asks) for (const level of [0.5, 0.06]) {
      const r = LEAD && kind !== "follow" && kind !== "nobody"
        ? simulate(pieces, voice, 0.6, level, maxTries, { when, db, room }, kind)
        : simulate([pieces.join(" ")], voice, 0, level, maxTries, { when, db, room }, kind);
      if (!r) continue;
      n++; lengths.push(r.endedAt); splits += r.splits ?? 0;
      if (!r.sent) continue;
      sent++; waits.push(r.wait); live.push(r.liveMs ?? r.endedAt);
      if (r.whole) whole++; if (r.missing) missing++; if (r.chatter) mixed++; if (r.capped) capped++; if (r.busy) cut++; if (r.done) done++;
    }
    waits.sort((a, b) => a - b); lengths.sort((a, b) => a - b); live.sort((a, b) => a - b);
    const roomName = room.type === "babble" ? `${room.size} kids at once` : "others taking turns";
    const head = `${rulesName}, ${kind}${LEAD ? " (filler first)" : ""}, ${LIVE ? "live" : `early tries ${maxTries}`}, ${roomName} ${when} at ${db} dB:`;
    if (kind === "nobody") {
      console.log(`${head} sent ${sent}/${n} (the rest closed quietly), ran to the 10 s cap ${capped} | audio sent median ${(q(live, 0.5) / 1000).toFixed(1)} s, 90% ${(q(live, 0.9) / 1000).toFixed(1)} s`);
      continue;
    }
    console.log(`${head} clean ${whole}/${n}, request cut short ${missing}, others' words in it ${mixed}, ran to the 10 s cap ${capped}${LIVE ? `, busy cut ${cut}, asker done ${done}, commits inside the request ${splits}` : ""}${sent < n ? `, never heard ${n - sent}` : ""} | turn length median ${(q(lengths, 0.5) / 1000).toFixed(1)} s, 90% ${(q(lengths, 0.9) / 1000).toFixed(1)} s | words after the request median ${q(waits, 0.5)} ms, 90% ${q(waits, 0.9)} ms`);
  }
  process.exit(0);
}
for (const kind of KINDS.filter(k => k !== "nobody")) for (const maxTries of LIVE ? [0] : triesList.length ? triesList : [1, 2]) {
  for (const pause of kind === "follow" ? [0] : PAUSES) {
    const waits = []; let calls = 0, cut = 0, n = 0, capped = 0, splits = 0, unheard = 0;
    for (const voice of VOICES) for (const pieces of kind === "follow" ? FOLLOW_ASKS : ASKS) for (const level of [0.5, 0.06]) {
      const asked = pause === 0 ? [pieces.join(" ")] : pieces;
      const r = simulate(asked, voice, pause, level, maxTries, null, kind);
      if (!r) continue;
      n++; splits += r.splits ?? 0;
      if (!r.sent) { unheard++; continue; }
      waits.push(r.wait); calls += r.calls; if (!r.whole) cut++; if (r.capped) capped++;
    }
    waits.sort((a, b) => a - b);
    console.log(`${rulesName}, ${kind}, ${LIVE ? `live (finished after ${LIVE_FINISHED_MS} ms quiet)` : `early tries ${maxTries}`}, pause mid-sentence ${pause}s: words in hand after speech ends median ${q(waits, 0.5)} ms, 90% ${q(waits, 0.9)} ms, worst ${q(waits, 1)} ms | ${LIVE ? "clip transcriptions too (slow live)" : "transcriptions a turn"} ${(calls / n).toFixed(2)} | turns cut short ${cut}/${n}${unheard ? `, never heard ${unheard}` : ""}${capped ? `, ran to the 10 s cap ${capped}` : ""}${LIVE ? `, commits inside the request ${splits}` : ""}${TAIL_DB ? ` (after the pause ${TAIL_DB} dB quieter)` : ""}`);
  }
}
