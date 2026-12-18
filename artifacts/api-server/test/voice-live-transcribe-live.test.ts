// Opt-in live check of live transcription (gpt-live-transcribe) against
// OpenAI's real Realtime API, with the server's own session settings and
// relay (lib/liveTranscribe.ts) and the screen's own end-of-turn rules
// (home-hub-web lib/kioskTurn.ts, lib/kioskLiveTurn.ts).
//
//   VOICE_LIVE=1 railway run --service homehub npx --yes pnpm@12.3.4 --filter @workspace/api-server run test:voice-live-transcribe-live
//
// Makes a few asks with macOS `say` (24 kHz, room hum added, one or two with
// a pause mid-sentence), streams each in real time (20 ms at a time, as the
// screen does), commits at each pause and reads the segments like the screen,
// then prints for each: how long after the words ended they were in hand,
// commit → segment times, the stream's connect time, what was heard against
// what was said, and the cost. VOICE_LIVE_DELAYS (default "low,minimal") runs
// each ask once per delay setting. About 2 cents (a minute of audio at
// $0.017). Fails only when a stream fails or nothing comes back.
//
// From Node it skips the Opus step: the "packets" are raw 10 ms float pieces
// the relay passes through as they are (the real screen sends Opus, which the
// server decodes; test:voice-live-transcribe covers that). The OpenAI side is
// the WebSocket the server uses; the screen's own hop to the server is not
// in these numbers (about one round trip on the house's Wi-Fi).

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { LIVE_RATE, LiveRelay, openOpenAiLiveLink, type LiveDelay, type LiveToScreen } from "../src/lib/liveTranscribe";
import { speechGate, turnEnd } from "../../home-hub-web/src/lib/kioskTurn";
import { LIVE_HEDGE_MS, LiveTurn } from "../../home-hub-web/src/lib/kioskLiveTurn";

if (process.env.VOICE_LIVE !== "1") {
  console.log("live transcription check skipped (set VOICE_LIVE=1, with the OpenAI key in the environment, to run it)");
  process.exit(0);
}
const { openai } = await import("@workspace/integrations-openai-ai-server");

const DELAYS = (process.env.VOICE_LIVE_DELAYS ?? "low,minimal").split(",").map(value => value.trim()).filter(Boolean) as LiveDelay[];
const CHUNK_MS = 20;
const SILENCE_STOP_MS = 800, EARLY_SILENCE_STOP_MS = 1_200, EARLY_SPEECH_MS = 1_200, UNFINISHED_SILENCE_MS = 1_600;
const PRICE_PER_MINUTE = 0.017;

const ASKS: Array<{ voice: string; pieces: string[]; pause: number }> = [
  { voice: "Samantha", pieces: ["set a timer for ten minutes"], pause: 0 },
  { voice: "Daniel", pieces: ["what's the weather tomorrow"], pause: 0 },
  { voice: "Samantha", pieces: ["play some Taylor Swift in the kitchen"], pause: 0 },
  { voice: "Karen", pieces: ["remind me to take out the trash", "at seven"], pause: 0.9 },
  { voice: "Daniel", pieces: ["what's on the calendar", "for Saturday"], pause: 0.6 },
  { voice: "Samantha", pieces: ["how many stars does Emma have"], pause: 0 },
];

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "live-transcribe-"));
function say(voice: string, text: string): Float32Array {
  const file = path.join(dir, `${voice}-${text.replace(/\W+/g, "_").slice(0, 40)}.wav`);
  execFileSync("say", ["-v", voice, "-o", file, `--data-format=LEI16@${LIVE_RATE}`, text]);
  const bytes = fs.readFileSync(file);
  let at = 12;
  while (at < bytes.length) {
    const id = bytes.toString("ascii", at, at + 4), length = bytes.readUInt32LE(at + 4);
    if (id === "data") {
      const out = new Float32Array(length / 2);
      for (let i = 0; i < out.length; i++) out[i] = bytes.readInt16LE(at + 8 + i * 2) / 32768;
      return out;
    }
    at += 8 + length + (length % 2);
  }
  throw new Error("no audio");
}

let seed = 5;
const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
/** The ask as the tablet would hear it: a moment of room first, the pieces, then 3 s of room. Returns the clip and where the words end (ms). */
function clipFor(ask: (typeof ASKS)[number]): { clip: Float32Array; speechEndMs: number } {
  const parts: Float32Array[] = [new Float32Array(Math.round(0.3 * LIVE_RATE))];
  let t = 0.3, end = 0;
  ask.pieces.forEach((words, index) => {
    if (index > 0) { parts.push(new Float32Array(Math.round(ask.pause * LIVE_RATE))); t += ask.pause; }
    const audio = say(ask.voice, words);
    let peak = 0, last = 0;
    for (const x of audio) peak = Math.max(peak, Math.abs(x));
    for (let i = 0; i < audio.length; i++) if (Math.abs(audio[i]) > peak * 0.05) last = i;
    end = (t + last / LIVE_RATE) * 1000;
    parts.push(audio);
    t += audio.length / LIVE_RATE;
  });
  parts.push(new Float32Array(3 * LIVE_RATE));
  const clip = new Float32Array(parts.reduce((n, part) => n + part.length, 0));
  let offset = 0;
  for (const part of parts) { clip.set(part, offset); offset += part.length; }
  let peak = 0;
  for (const x of clip) peak = Math.max(peak, Math.abs(x));
  let hum = 0;
  for (let i = 0; i < clip.length; i++) { hum = hum * 0.97 + (random() - 0.5) * 0.03; clip[i] = (clip[i] * 0.5) / peak + hum * 0.018; }
  return { clip, speechEndMs: end };
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, Math.max(0, ms)));
const normal = (text: string) => text.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\b(\d+)\b/g, m => ({ "10": "ten", "7": "seven" } as Record<string, string>)[m] ?? m).replace(/\s+/g, " ").trim();

interface Result { delay: LiveDelay; ask: string; deltaAllWordsAfterEndMs: number | null; wordsAfterEndMs: number | null; commitMs: number[]; readyMs: number | null; heard: string; right: boolean; audioMs: number; outcome: string; how: string }

async function run(delay: LiveDelay, ask: (typeof ASKS)[number]): Promise<Result> {
  const { clip, speechEndMs } = clipFor(ask);
  const said = ask.pieces.join(" ");
  const openLink = openOpenAiLiveLink({ baseURL: openai.baseURL, apiKey: openai.apiKey ?? "", delay });
  const commitAt = new Map<number, number>();
  // Partial words (deltas) as they come, all items together: when did they first hold every word said?
  let partial = "";
  let deltaAllAt: number | null = null;
  // Per item: its deltas joined, when the last one came (ms since start), and when it completed.
  const items = new Map<string, { text: string; lastDeltaAt: number; completedAt?: number; completed?: string }>();
  const wanted = normal(ask.pieces.join(" ")).split(" ");
  const commitMs: number[] = [];
  let ready = false;
  let failed: string | null = null;
  let summary: { audioMs: number; readyMs: number | null; outcome: string } = { audioMs: 0, readyMs: null, outcome: "" };
  const t0 = performance.now();
  const turn = new LiveTurn(n => { commitAt.set(n, performance.now()); relay.text(JSON.stringify({ t: "commit", n })); });
  const relay = new LiveRelay({
    now: () => Date.now(),
    decode: packet => new Float32Array(packet.buffer.slice(packet.byteOffset, packet.byteOffset + packet.byteLength)),
    openLink: handlers => openLink("A family talking to their kitchen wall screen: timers, reminders, chores, meals, weather, calendar, music. Names: Emma, Holden, Daphne.", {
      ...handlers,
      completed: (itemId, text) => {
        const item = items.get(itemId) ?? { text: "", lastDeltaAt: NaN };
        item.completedAt = performance.now() - t0;
        item.completed = text;
        items.set(itemId, item);
        handlers.completed(itemId, text);
      },
      delta: (itemId, text) => {
        const item = items.get(itemId) ?? { text: "", lastDeltaAt: NaN };
        item.text += text;
        item.lastDeltaAt = performance.now() - t0;
        items.set(itemId, item);
        partial += text;
        const got = normal(partial).split(" ");
        if (deltaAllAt === null && wanted.every(word => got.includes(word))) deltaAllAt = performance.now() - t0;
      },
    }),
    start: () => 12,
    spend: () => undefined,
    toScreen: (message: LiveToScreen) => {
      if (message.t === "ready") ready = true;
      else if (message.t === "text") { commitMs.push(Math.round(performance.now() - (commitAt.get(message.n) ?? t0))); turn.segment(message.n, message.text); }
      else failed = message.t;
    },
    closeScreen: () => undefined,
    log: value => { summary = value; },
  });
  relay.text(JSON.stringify({ t: "start" }));

  // The screen's own rules, chunk by chunk in real time.
  const gate = speechGate();
  const size = (LIVE_RATE * CHUNK_MS) / 1000;
  let firstLoud = 0, lastLoud = 0, override = 0, endedAt: number | null = null, how = "";
  for (let k = 0, off = 0; off < clip.length; k++, off += size) {
    await sleep(t0 + k * CHUNK_MS - performance.now());
    const chunk = clip.slice(off, off + size);
    // Two 10 ms "packets" (the relay's frame limit), as raw floats.
    for (const half of [chunk.subarray(0, size / 2), chunk.subarray(size / 2)]) relay.packet(new Uint8Array(half.slice().buffer));
    let sum = 0;
    for (const x of chunk) sum += x * x;
    const at = (k + 1) * CHUNK_MS;
    const talking = gate.loud(Math.sqrt(sum / chunk.length), CHUNK_MS, at);
    if (talking) { lastLoud = at; if (!firstLoud) firstLoud = at; override = 0; }
    if (!firstLoud) continue;
    turn.step(talking, at - lastLoud);
    const decision = turn.decision(at - lastLoud);
    if (decision === "end") { endedAt = at; how = "words finished"; break; }
    if (decision === "wait") override = UNFINISHED_SILENCE_MS;
    const quietFor = override || (lastLoud - firstLoud < EARLY_SPEECH_MS ? EARLY_SILENCE_STOP_MS : SILENCE_STOP_MS);
    if (at - lastLoud > quietFor) { endedAt = at; how = "quiet"; break; }
    if (failed) break;
  }
  // The turn is over: the last words (the screen would hedge with the clip after LIVE_HEDGE_MS).
  turn.finish();
  let words = turn.words();
  const waitUntil = performance.now() + 4_000;
  while (words === null && !failed && performance.now() < waitUntil) { await sleep(10); words = turn.words(); }
  const wordsAt = performance.now() - t0;
  if (process.env.VOICE_LIVE_TRACE === "1") {
    for (const [id, item] of items) {
      console.log(`  ${id.slice(-6)}: last delta ${Math.round(item.lastDeltaAt - speechEndMs)} ms after speech end, completed ${item.completedAt === undefined ? "never" : Math.round(item.completedAt - speechEndMs)} ms; deltas ${item.text.trim() === (item.completed ?? "").trim() ? "equal" : `DIFFER ("${item.text}" vs "${item.completed}")`}`);
    }
    const commits = [...commitAt.values()].map(at => Math.round(at - t0 - speechEndMs));
    console.log(`  commits at ${commits.join(", ")} ms after speech end`);
  }
  relay.text(JSON.stringify({ t: "end" }));
  const heard = words ?? "";
  return {
    delay, ask: said,
    deltaAllWordsAfterEndMs: deltaAllAt === null ? null : Math.round(deltaAllAt - speechEndMs),
    wordsAfterEndMs: words === null ? null : Math.round(wordsAt - speechEndMs),
    commitMs, readyMs: summary.readyMs, heard,
    right: normal(heard) === normal(said),
    audioMs: summary.audioMs,
    outcome: failed ?? (ready ? summary.outcome : "never ready"),
    how: `${how}${endedAt === null ? "" : `, quiet ${Math.round(endedAt - lastLoud)} ms`}; turnEnd ${turnEnd(heard)}`,
  };
}

const results: Result[] = [];
for (const ask of ASKS) {
  for (const delay of DELAYS) {
    const result = await run(delay, ask);
    results.push(result);
    console.log(`${delay.padEnd(7)} | ${result.wordsAfterEndMs === null ? "no words" : `words ${String(result.wordsAfterEndMs).padStart(4)} ms after speech ended`} | partial words all there ${result.deltaAllWordsAfterEndMs ?? "never"} ms | commit→text ${result.commitMs.join(", ") || "-"} ms | ready ${result.readyMs ?? "-"} ms | ${result.right ? "right" : "DIFFERS"}: "${result.heard}" (said "${result.ask}") | ${result.how} | ${result.outcome}`);
    await sleep(300);
  }
}

const quantile = (values: number[], q: number) => values.length ? values.slice().sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(q * values.length))] : NaN;
for (const delay of DELAYS) {
  const mine = results.filter(result => result.delay === delay);
  const waits = mine.flatMap(result => result.wordsAfterEndMs === null ? [] : [result.wordsAfterEndMs]);
  const commits = mine.flatMap(result => result.commitMs);
  const readies = mine.flatMap(result => result.readyMs === null ? [] : [result.readyMs]);
  const partials = mine.flatMap(result => result.deltaAllWordsAfterEndMs === null ? [] : [result.deltaAllWordsAfterEndMs]);
  console.log(`${delay}: words in hand after speech ended median ${quantile(waits, 0.5)} ms (worst ${quantile(waits, 1)}); commit → text median ${quantile(commits, 0.5)} ms, 90% ${quantile(commits, 0.9)} ms, worst ${quantile(commits, 1)}; connect + settings median ${quantile(readies, 0.5)} ms; partial words all there median ${quantile(partials, 0.5)} ms (${partials.length}/${mine.length}); right ${mine.filter(result => result.right).length}/${mine.length}; past the hedge (${LIVE_HEDGE_MS} ms) ${commits.filter(ms => ms > LIVE_HEDGE_MS).length}`);
}
const audioMs = results.reduce((sum, result) => sum + result.audioMs, 0);
console.log(`audio streamed ${(audioMs / 1000).toFixed(1)} s, about $${((audioMs / 60_000) * PRICE_PER_MINUTE).toFixed(3)}`);
fs.rmSync(dir, { recursive: true, force: true });
const broken = results.filter(result => result.wordsAfterEndMs === null);
if (broken.length) {
  console.error(`${broken.length} of ${results.length} asks got no words back`);
  process.exit(1);
}
