// How long after someone stops talking the wall screen has their words:
// runs the screen's own end-of-turn rules (src/lib/kioskTurn.ts: the speech
// gate, early tries, turnEnd) over tablet-shaped clips made with macOS `say`
// (48 kHz, room hum, a quieter far version, some with a pause mid-sentence the
// way wake turns often have one), with transcription taking as long as it did
// on the tablet (production logs, 2026-12-13: about 1 s plus 0.15 s per second
// of audio). Nothing is sent anywhere.
//
//   node dev/voice-turn-sim.mjs [tries…]     e.g. node dev/voice-turn-sim.mjs 1 2
//   SIM_BASE_MS=4000 node dev/voice-turn-sim.mjs 1 2   (OpenAI having a slow moment)
//   SIM_UPLINK_KBPS=45 SIM_FORMAT=wav|opus node dev/voice-turn-sim.mjs 1 2   (the upload too)
//   SIM_CHECK_MS=250 SIM_SILENCE_MS=700 SIM_SHORT_SILENCE_MS=1000 …   (other end-of-turn waits than the screen's)
//   SIM_LIVE=1 node dev/voice-turn-sim.mjs   (live transcription, src/lib/kioskLiveTurn.ts: a segment
//     committed at each pause, back after a time drawn from OpenAI's measured commit → text times;
//     SIM_LIVE_FINISHED_MS overrides LIVE_FINISHED_QUIET_MS, SIM_LIVE_HOP_MS the screen ↔ server hop)
// 2026-12-17, opus over 45 KB/s, words in hand after speech ends (median, 90%), pauses 0 / 0.5 / 0.9 s:
// clips with gpt-transcribe (SIM_BASE_MS=600, its measured median) 1335/1513, 1369/1670, 1127/1657 ms,
// cut short 7, 12, 34 of 80, 1.05–1.51 transcriptions a turn; live 912/1173, 904/1117, 833/1125 ms,
// cut short 7, 13, 35, no clip transcriptions.
//   SIM_BUSY=1   (a busy kitchen, wake turns: others keep talking all through the turn, or starting
//     just after the request, at SIM_BUSY_DB (default -6 and -12) against the one who asked; reports how
//     many turns got exactly the request ("clean"), lost some of it, took others' words too, or ran to the
//     10 s cap. SIM_RULES=old leaves out the busy-room rules (lib/kioskTurn.ts askerGate,
//     lib/kioskLiveTurn.ts busyWords) to compare; without SIM_BUSY the usual quiet turns show they don't
//     cut anyone off.)
//   SIM_BUSY=1 SIM_LEAD=1   (busy turns that start with a filler or the name and a pause, "Okay." …
//     "what's the weather tomorrow", plus one- and two-word commands; SIM_FILLER_RULE=off ends on the
//     filler as busyWords did before 2026-12-20 (lib/kioskLiveTurn.ts busyRequest))
// 2026-12-14, SIM_BASE_MS=450 opus over 45 KB/s: the early try at 250 ms instead of 350 had the words
// ~110 ms sooner but cut twice as many turns short (15 against 7 of 80), so it stays at 350.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { EARLY_CHECK_MS as CHECK_MS, EARLY_MIN_SPEECH_MS, askerGate, speechGate, turnEnd } from "../src/lib/kioskTurn.ts";
import { BUSY_CUT_MS, LIVE_FINISHED_QUIET_MS, LIVE_HEDGE_MS, LiveTurn, busyRequest } from "../src/lib/kioskLiveTurn.ts";
const EARLY_CHECK_MS = Number(process.env.SIM_CHECK_MS ?? CHECK_MS);

const R = 48000;
const CHUNK_MS = 20;
const MAX_RECORD_MS = 10_000;
const BUSY = process.env.SIM_BUSY === "1";
const BUSY_DBS = (process.env.SIM_BUSY_DB ?? "-6,-12").split(",").map(Number);
const NEW_RULES = process.env.SIM_RULES !== "old";
const BUSY_CUT = Number(process.env.SIM_BUSY_CUT_MS ?? BUSY_CUT_MS);
const LEAD = process.env.SIM_LEAD === "1";
const FILLER_RULE = process.env.SIM_FILLER_RULE === "off" ? () => true : busyRequest;
// SIM_LEAD: a filler or the name, a pause, then the request; and short commands.
const LEAD_ASKS = [
  ["okay", "what's the weather tomorrow"], ["hey Homie", "set a timer for ten minutes"], ["so", "what's for dinner tonight"],
  ["yes", "turn the music down"], ["um", "how many points does Emma have"], ["stop"], ["pause"], ["next song"],
];
// Other people in the kitchen, talking to each other (two voices taking turns).
const CHATTER = [
  "can you pass me the salt", "did you finish your homework yet", "I think the game starts at seven",
  "where did you put my shoes", "no I already did the dishes", "we should call grandma this weekend",
  "is there any more of that bread", "my soccer practice got moved", "who left the door open",
  "I can't find the remote anywhere",
];
const OTHERS = ["Kathy", "Fred", "Ralph"];
const SILENCE_STOP_MS = Number(process.env.SIM_SILENCE_MS ?? 800), EARLY_SILENCE_STOP_MS = Number(process.env.SIM_SHORT_SILENCE_MS ?? 1200), EARLY_SPEECH_MS = 1200, UNFINISHED_SILENCE_MS = 1600;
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
const silence = s => new Float32Array(Math.round(s * R));
const join = parts => { const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0)); let at = 0; for (const p of parts) { out.set(p, at); at += p.length; } return out; };
let seed = 3; const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;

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

/** Where the words in a `say` clip really stop (it pads its files with quiet), in samples. */
function lastLoud(a) { let peak = 0, last = 0; for (const x of a) peak = Math.max(peak, Math.abs(x)); for (let i = 0; i < a.length; i++) if (Math.abs(a[i]) > peak * 0.05) last = i; return last; }
/**
 * Others talking from `from` seconds to the end of the clip (`length` samples), peaking at `level`:
 * the sound, and each line's end (with `other: true`) for the "text so far".
 */
function chatter(voice, from, length, level) {
  const out = new Float32Array(length); const ends = []; let at = Math.round(from * R); let n = 0;
  const speakers = OTHERS.filter(v => v !== voice);
  while (at < length) {
    const a = say(speakers[n % 2], CHATTER[n % CHATTER.length]); let peak = 0; for (const x of a) peak = Math.max(peak, Math.abs(x));
    for (let i = 0; i < a.length && at + i < length; i++) out[at + i] = (a[i] / peak) * level;
    ends.push({ at: (at + lastLoud(a)) / R, words: CHATTER[n % CHATTER.length], other: true });
    at += a.length + Math.round((0.15 + rnd() * 0.25) * R); n++;
  }
  return { out, ends };
}

function simulate(pieces, voice, pauseS, level, maxTries, busy = null) {
  // Each piece, and when it ends (seconds into the clip), so the "text so far" is known.
  const parts = [silence(0.15)]; const ends = []; let t = 0.15;
  pieces.forEach((words, i) => {
    if (i > 0) { parts.push(silence(pauseS)); t += pauseS; }
    const a = say(voice, words); parts.push(a);
    // Where the words really stop (say pads its files with quiet).
    let peak = 0, last = 0; for (const x of a) peak = Math.max(peak, Math.abs(x));
    for (let i = 0; i < a.length; i++) if (Math.abs(a[i]) > peak * 0.05) last = i;
    ends.push({ at: t + last / R, words }); t += a.length / R;
  });
  parts.push(silence(busy ? 11 : 3));
  let clip = join(parts);
  let peak = 0; for (const x of clip) peak = Math.max(peak, Math.abs(x));
  let hum = 0;
  clip = clip.map(x => { hum = hum * 0.97 + (rnd() - 0.5) * 0.03; return x * level / peak + hum * 0.018; });
  const request = ends.slice();
  if (busy) {
    // "during": the room was already talking when the name was said; "after": they start just after the request.
    const from = busy.when === "during" ? 0 : ends[ends.length - 1].at + 0.3;
    const room = chatter(voice, from, clip.length, level * Math.pow(10, busy.db / 20));
    for (let i = 0; i < clip.length; i++) clip[i] += room.out[i];
    ends.push(...room.ends);
    ends.sort((a, b) => a.at - b.at);
  }
  const asked = request.map(e => e.words).join(" ");
  // What a transcript of these words is: the request alone, some of it missing, or others' words in it.
  const judge = text => ({ whole: text === asked, missing: request.some(e => !text.includes(e.words)), chatter: ends.some(e => e.other && text.includes(e.words)) });

  if (LIVE) return simulateLive(clip, pieces, ends, request, judge);
  const gate = speechGate();
  const asker = askerGate();
  let speechSeen = false, firstLoud = 0, lastLoud = 0, quietOverride = 0, tries = 0, early = null, endedAt = null;
  // When the uplink is free again (an upload in progress holds it; a dropped try frees it).
  let linkFreeAt = 0;
  const size = (R * CHUNK_MS) / 1000;
  for (let off = 0, now = 0; off < clip.length; off += size, now += CHUNK_MS) {
    const chunk = clip.subarray(off, off + size); let sum = 0; for (const x of chunk) sum += x * x;
    const at = now + CHUNK_MS;
    const reading = Math.sqrt(sum / chunk.length);
    if (at >= MAX_RECORD_MS) { endedAt = at; break; }
    if (gate.loud(reading, CHUNK_MS, at) && (!NEW_RULES || asker.asker(reading, CHUNK_MS))) {
      if (early && speechSeen) { linkFreeAt = Math.min(linkFreeAt, at); early = null; quietOverride = 0; }
      lastLoud = at; if (!firstLoud) firstLoud = at; speechSeen = true;
    }
    if (!speechSeen) continue;
    // An early try's answer arriving: maybe end the turn now, or wait longer.
    if (early && !early.read && at >= early.readyAt) {
      early.read = true;
      const end = turnEnd(early.text);
      if (end === "finished") { endedAt = at; break; }
      if (end === "unfinished") quietOverride = UNFINISHED_SILENCE_MS;
    }
    if (!early && tries < maxTries && at - lastLoud >= EARLY_CHECK_MS && lastLoud - firstLoud >= EARLY_MIN_SPEECH_MS) {
      tries++;
      // The clip so far: everything up to now.
      const spokenS = at / 1000;
      const sent = Math.max(at, linkFreeAt) + uploadMs(spokenS);
      linkFreeAt = sent;
      early = { lastLoud, readyAt: sent + transcribeMs(spokenS), read: false, text: ends.filter(e => e.at <= spokenS).map(e => e.words).join(" ") };
    }
    const quietFor = quietOverride || (lastLoud - firstLoud < EARLY_SPEECH_MS ? EARLY_SILENCE_STOP_MS : SILENCE_STOP_MS);
    if (at - lastLoud > quietFor) { endedAt = at; break; }
  }
  const speechEnd = request[request.length - 1].at * 1000;
  if (endedAt === null) return null;
  const kept = early && early.lastLoud === lastLoud;
  // A try that wasn't kept is cancelled when the turn ends, but its upload may already hold the link.
  if (!kept && early) linkFreeAt = Math.min(linkFreeAt, endedAt);
  const wordsAt = kept ? Math.max(endedAt, early.readyAt) : Math.max(endedAt, linkFreeAt) + uploadMs(endedAt / 1000) + transcribeMs(endedAt / 1000);
  // Cut short: the words used aren't everything that was asked (an early try's
  // text, or a turn that ended in a mid-sentence pause before the rest was said).
  const saidBy = ms => ends.filter(e => e.at * 1000 <= ms).map(e => e.words).join(" ");
  const text = kept ? early.text : saidBy(endedAt);
  return { wait: wordsAt - speechEnd, calls: tries + (kept ? 0 : 1), ...judge(text), capped: endedAt >= MAX_RECORD_MS, endedAt };
}

// The same clip with live transcription: KioskVoice's live rules (no early tries while it works).
function simulateLive(clip, pieces, ends, request, judge) {
  const gate = speechGate();
  const asker = askerGate();
  let busyText = null;
  const segments = []; // { n, from, to, readyAt }
  let lastCommitAt = 0;
  let now = 0;
  const turn = new LiveTurn(n => {
    segments.push({ n, from: lastCommitAt, to: now, readyAt: now + LIVE_HOP_MS + LIVE_COMMIT_MS[Math.floor(rnd() * LIVE_COMMIT_MS.length)] });
    lastCommitAt = now;
  });
  const deliver = at => {
    for (const segment of segments) {
      if (segment.delivered || segment.readyAt > at) continue;
      segment.delivered = true;
      turn.segment(segment.n, ends.filter(e => e.at * 1000 > segment.from && e.at * 1000 <= segment.to).map(e => e.words).join(" "));
    }
  };
  let speechSeen = false, firstLoud = 0, lastLoud = 0, quietOverride = 0, endedAt = null;
  const size = (R * CHUNK_MS) / 1000;
  for (let off = 0, t = 0; off < clip.length; off += size, t += CHUNK_MS) {
    const chunk = clip.subarray(off, off + size); let sum = 0; for (const x of chunk) sum += x * x;
    const at = t + CHUNK_MS;
    now = at;
    deliver(at);
    const reading = Math.sqrt(sum / chunk.length);
    if (at >= MAX_RECORD_MS) { endedAt = at; break; }
    const talking = gate.loud(reading, CHUNK_MS, at) && (!NEW_RULES || asker.asker(reading, CHUNK_MS));
    if (talking) { lastLoud = at; if (!firstLoud) firstLoud = at; speechSeen = true; quietOverride = 0; }
    if (!speechSeen) continue;
    turn.step(talking, at - lastLoud, at);
    // A busy room: a whole request, then the room kept talking (the screen does this on wake turns).
    if (NEW_RULES && (busyText = turn.busyWords(at, BUSY_CUT, FILLER_RULE)) !== null) { endedAt = at; break; }
    const decision = turn.decision(at - lastLoud, LIVE_FINISHED_MS);
    if (decision === "end") { endedAt = at; break; }
    if (decision === "wait") quietOverride = UNFINISHED_SILENCE_MS;
    const quietFor = quietOverride || (lastLoud - firstLoud < EARLY_SPEECH_MS ? EARLY_SILENCE_STOP_MS : SILENCE_STOP_MS);
    if (at - lastLoud > quietFor) { endedAt = at; break; }
  }
  if (endedAt === null) return null;
  if (busyText !== null) {
    // The words are already in hand: the request's segments, nothing more is waited for.
    return { wait: endedAt - request[request.length - 1].at * 1000, calls: 0, ...judge(busyText), capped: false, endedAt, segments: segments.length, busy: true };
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
  const speechEnd = request[request.length - 1].at * 1000;
  return { wait: wordsAt - speechEnd, calls: hedged ? 1 : 0, ...judge(text), capped: endedAt >= MAX_RECORD_MS, endedAt, segments: segments.length };
}

const triesList = process.argv.slice(2).map(Number).filter(Boolean);
if (BUSY) {
  for (const maxTries of LIVE ? [0] : triesList.length ? triesList : [2]) for (const when of ["during", "after"]) for (const db of BUSY_DBS) {
    const waits = [], lengths = []; let n = 0, whole = 0, missing = 0, mixed = 0, capped = 0, cut = 0;
    for (const voice of VOICES) for (const pieces of LEAD ? LEAD_ASKS : ASKS) for (const level of [0.5, 0.06]) {
      const r = LEAD ? simulate(pieces, voice, 0.6, level, maxTries, { when, db }) : simulate([pieces.join(" ")], voice, 0, level, maxTries, { when, db });
      if (!r) continue;
      n++; waits.push(r.wait); lengths.push(r.endedAt);
      if (r.whole) whole++; if (r.missing) missing++; if (r.chatter) mixed++; if (r.capped) capped++; if (r.busy) cut++;
    }
    waits.sort((a, b) => a - b); lengths.sort((a, b) => a - b);
    const q = (list, p) => Math.round(list[Math.min(list.length - 1, Math.floor(p * list.length))]);
    console.log(`${NEW_RULES ? `busy-room rules${LEAD ? (FILLER_RULE === busyRequest ? " (fillers wait)" : " (fillers end it)") : ""}` : "old rules"}${LEAD ? ", filler first" : ""}, ${LIVE ? "live" : `early tries ${maxTries}`}, others talking ${when} at ${db} dB: clean ${whole}/${n}, request cut short ${missing}, others' words in it ${mixed}, ran to the 10 s cap ${capped}${LIVE && NEW_RULES ? `, ended by the busy cut ${cut}` : ""} | turn length median ${(q(lengths, 0.5) / 1000).toFixed(1)} s | words after the request median ${q(waits, 0.5)} ms, 90% ${q(waits, 0.9)} ms`);
  }
  process.exit(0);
}
for (const maxTries of LIVE ? [0] : triesList.length ? triesList : [1, 2]) {
  for (const pause of PAUSES) {
    const waits = []; let calls = 0, cut = 0, n = 0, capped = 0;
    for (const voice of VOICES) for (const pieces of ASKS) for (const level of [0.5, 0.06]) {
      const asked = pause === 0 ? [pieces.join(" ")] : pieces;
      const r = simulate(asked, voice, pause, level, maxTries);
      if (!r) continue;
      n++; waits.push(r.wait); calls += r.calls; if (!r.whole) cut++; if (r.capped) capped++;
    }
    waits.sort((a, b) => a - b);
    const q = p => Math.round(waits[Math.min(waits.length - 1, Math.floor(p * waits.length))]);
    console.log(`${LIVE ? `live (finished after ${LIVE_FINISHED_MS} ms quiet)` : `early tries ${maxTries}`}, pause mid-sentence ${pause}s: words in hand after speech ends median ${q(0.5)} ms, 90% ${q(0.9)} ms, worst ${q(1)} ms | ${LIVE ? "clip transcriptions too (slow live)" : "transcriptions a turn"} ${(calls / n).toFixed(2)} | turns cut short ${cut}/${n}${capped ? `, ran to the 10 s cap ${capped}` : ""}${NEW_RULES ? "" : " (old rules)"}`);
  }
}
