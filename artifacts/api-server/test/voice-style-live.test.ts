// Opt-in live check of Homie's styles (Settings → Voice → Homie's style)
// against OpenAI's real Realtime API, through the server's own speech code
// (lib/voiceSpeech.ts synthesizeSpeech: the same instructions, voice, speed,
// model and transcript gate as the wall screen).
//
//   VOICE_STYLE_LIVE=1 railway run --service homehub npx --yes pnpm@12.3.4 --filter @workspace/api-server run test:voice-style-live
//
// Says the same lines in each style (an answer, a reminder, a timer starting
// and ringing, a cheer and the Settings sample), keeps each as a WAV
// (VOICE_STYLE_LIVE_OUT, else a new temp folder: calm-1.wav, hype-1.wav…) and
// prints, per line and on average, what test/speechProsody.ts measures:
// pitch (median, range and spread, in semitones), loudness, brightness (vocal
// effort), words a second and pauses, then hype minus calm, plus how long each
// line took to connect and, once connected (as with a pooled connection), to
// its first sound past the transcript gate. Lines are streamed the way
// /voice/speak-stream streams them, so the gate is the wall screen's own.
// About 8 cents a run (calm on the mini model at $20 per million audio tokens,
// hype on gpt-realtime-2.1 at $64); VOICE_STYLE_LIVE_REPEAT=2 says each twice.
// Stops early past VOICE_STYLE_LIVE_MAX_USD (default 0.25). Fails when a line
// can't be made, the transcript gate throws one away, or hype isn't clearly
// livelier than calm (HYPE_MUST below).
//
// Other knobs: VOICE_STYLE_LIVE_STYLES (default "calm,hype"),
// VOICE_STYLE_LIVE_VOICE (default the household default, marin).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DEFAULT_SPEECH_VOICE, SAMPLE_LINE, SPEECH_SAMPLE_RATE, SpeechError, isSpeechStyle, isSpeechVoice, readAloudRules,
  speechModelFor, speechSpeedFor, synthesizeSpeech, wavToPcm, type ConnectRealtime, type SpeechStyle,
} from "../src/lib/voiceSpeech";
import { pcm16ToFloat, prosody, wordCount, type Prosody } from "./speechProsody";

if (process.env.VOICE_STYLE_LIVE !== "1") {
  console.log("Homie's style live check skipped (set VOICE_STYLE_LIVE=1, with the OpenAI key in the environment, to run it)");
  process.exit(0);
}
const { openRealtimeLink } = await import("@workspace/integrations-openai-ai-server");

/** The same words in every style: what Homie says most (reminders, timers, cheers) plus an answer and the Settings sample. */
const LINES: Array<{ kind: string; text: string }> = [
  { kind: "answer", text: "Tomorrow will be sunny with a high of 45, so it's a great day for the sledding hill." },
  { kind: "reminder", text: "Holden, take your library book to school." },
  { kind: "timer", text: "Timer set for 10 minutes." },
  { kind: "timer done", text: "Pasta and cookies are done." },
  { kind: "cheer", text: "Touchdown, Holden! Ten stars!" },
  { kind: "sample", text: SAMPLE_LINE },
];

/** OpenAI's prices, dollars per million tokens (2026-12): audio out, and text in (the instructions and the line). */
const PRICES: Record<string, { audioOut: number; textIn: number }> = {
  "gpt-realtime-2.1-mini": { audioOut: 20, textIn: 0.6 },
  "gpt-realtime-2.1": { audioOut: 64, textIn: 4 },
};
/** A failed line still cost something: count it as a long one. */
const FAILED_LINE_TOKENS = 300;
/** Instructions plus the line, in text tokens (about 4 characters each, rounded up). */
const inputTokens = (style: SpeechStyle, text: string) => Math.ceil((readAloudRules(style).length + text.length + 20) / 3.5);
const lineCost = (style: SpeechStyle, text: string, outputTokens: number) => {
  const price = PRICES[speechModelFor(style)] ?? { audioOut: 64, textIn: 4 };
  return (outputTokens * price.audioOut + inputTokens(style, text) * price.textIn) / 1e6;
};

const styles = (process.env.VOICE_STYLE_LIVE_STYLES ?? "calm,hype").split(",").map(value => value.trim()).filter(isSpeechStyle);
const voice = process.env.VOICE_STYLE_LIVE_VOICE ?? DEFAULT_SPEECH_VOICE;
const repeat = Math.max(1, Math.min(3, Number(process.env.VOICE_STYLE_LIVE_REPEAT ?? 1) || 1));
const maxUsd = Number(process.env.VOICE_STYLE_LIVE_MAX_USD ?? 0.25);
const outDir = process.env.VOICE_STYLE_LIVE_OUT ?? fs.mkdtempSync(path.join(os.tmpdir(), "voice-style-live-"));
if (!isSpeechVoice(voice) || styles.length === 0) throw new Error("VOICE_STYLE_LIVE_VOICE must be a Realtime voice and VOICE_STYLE_LIVE_STYLES name calm and/or hype");
fs.mkdirSync(outDir, { recursive: true });

interface Take {
  style: SpeechStyle; line: number; take: number; ok: boolean; reason?: string; ms: number; tokens: number | null;
  /** Opening the connection, then (from there, as with a pooled one) the first sound the gate let out, and how long the gate held it. */
  connectMs?: number; firstSoundMs?: number | null; heldMs?: number | null;
  numbers?: Prosody;
}
const takes: Take[] = [];
let spentUsd = 0;
let stopped = false;

const fixed = (value: number | null | undefined, digits = 1) => (value == null || !Number.isFinite(value) ? "–" : value.toFixed(digits));

console.log(`voice ${voice}; ${styles.map(style => `${style}: ${speechModelFor(style)} at speed ${speechSpeedFor(style)}`).join("; ")}; WAVs in ${outDir}`);
outer: for (let take = 1; take <= repeat; take++) {
  for (const [index, line] of LINES.entries()) {
    for (const style of styles) {
      if (spentUsd >= maxUsd) { stopped = true; break outer; }
      const started = Date.now();
      let connectedAt = started;
      let firstSoundAt: number | null = null;
      const connect: ConnectRealtime = async (model, timeoutMs) => {
        const link = await openRealtimeLink(model, timeoutMs);
        connectedAt = Date.now();
        return link;
      };
      try {
        const result = await synthesizeSpeech(connect, line.text, { voice, style }, undefined, () => { firstSoundAt ??= Date.now(); });
        const pcm = wavToPcm(result.audio);
        const name = repeat === 1 ? `${style}-${index + 1}.wav` : `${style}-${index + 1}-${take}.wav`;
        fs.writeFileSync(path.join(outDir, name), result.audio);
        spentUsd += lineCost(style, line.text, result.outputTokens ?? FAILED_LINE_TOKENS);
        takes.push({
          style, line: index, take, ok: true, ms: Date.now() - started, tokens: result.outputTokens,
          connectMs: connectedAt - started, firstSoundMs: firstSoundAt === null ? null : firstSoundAt - connectedAt, heldMs: result.heldMs,
          numbers: prosody(pcm16ToFloat(pcm), SPEECH_SAMPLE_RATE, wordCount(line.text)),
        });
      } catch (err) {
        spentUsd += lineCost(style, line.text, FAILED_LINE_TOKENS);
        takes.push({ style, line: index, take, ok: false, reason: err instanceof SpeechError ? err.reason : (err as Error)?.name, ms: Date.now() - started, tokens: null });
      }
    }
  }
}

const COLUMNS = ["line", "style", "secs", "words/s", "talk/s", "F0 Hz", "span st", "sd st", "rms dB", "peak dB", "loud sd", "bright", "pauses", "pause ms", "tokens", "conn ms", "1st snd", "held ms"];
console.log(COLUMNS.map(column => column.padStart(9)).join(""));
for (const take of takes) {
  const n = take.numbers;
  const cells = n
    ? [fixed(n.seconds, 2), fixed(n.wordsPerSecond, 2), fixed(n.articulationRate, 2), fixed(n.f0MedianHz, 0), fixed(n.f0SpanSemitones), fixed(n.f0SdSemitones, 2), fixed(n.rmsDb), fixed(n.peakDb), fixed(n.loudnessSdDb), fixed(n.brightnessDb), String(n.pauses), String(n.pauseMs), String(take.tokens ?? "–"), fixed(take.connectMs, 0), fixed(take.firstSoundMs, 0), fixed(take.heldMs, 0)]
    : [`(${take.reason})`];
  console.log([`${take.line + 1}${repeat > 1 ? `.${take.take}` : ""} ${LINES[take.line].kind}`.slice(0, 15).padEnd(15), take.style.padStart(5), ...cells.map(cell => cell.padStart(9))].join(""));
}

type Metric = keyof Prosody;
const METRICS: Metric[] = ["seconds", "wordsPerSecond", "articulationRate", "f0MedianHz", "f0SpanSemitones", "f0SdSemitones", "rmsDb", "peakDb", "loudnessSdDb", "brightnessDb", "pauses", "pauseMs", "longestPauseMs"];
const average = (values: number[]) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : NaN);
const of = (style: SpeechStyle, metric: Metric) => average(takes.filter(take => take.style === style && take.numbers && take.numbers[metric] != null).map(take => take.numbers![metric] as number));

console.log("\naverages");
for (const style of styles) console.log(`${style.padStart(5)}: ${METRICS.map(metric => `${metric} ${fixed(of(style, metric), 2)}`).join(", ")}`);
const timing = (style: SpeechStyle, key: "connectMs" | "firstSoundMs" | "heldMs" | "ms") =>
  average(takes.filter(take => take.style === style && take.ok && typeof take[key] === "number").map(take => take[key] as number));
for (const style of styles) {
  console.log(`${style.padStart(5)} timing: connect ${fixed(timing(style, "connectMs"), 0)} ms, then first sound ${fixed(timing(style, "firstSoundMs"), 0)} ms (gate held ${fixed(timing(style, "heldMs"), 0)} ms), whole line ${fixed(timing(style, "ms"), 0)} ms`);
}

// Hype minus calm, line by line (the same words, so pairs compare like with like), then averaged.
const pairs = new Map<Metric, number[]>();
/** Hype's median pitch over calm's, line for line, in semitones. */
const medianSt: number[] = [];
if (styles.includes("calm") && styles.includes("hype")) {
  for (const hype of takes.filter(take => take.style === "hype" && take.numbers)) {
    const calm = takes.find(take => take.style === "calm" && take.line === hype.line && take.take === hype.take && take.numbers);
    if (!calm) continue;
    for (const metric of METRICS) {
      const a = hype.numbers![metric], b = calm.numbers![metric];
      if (typeof a === "number" && typeof b === "number") pairs.set(metric, [...(pairs.get(metric) ?? []), a - b]);
    }
    const a = hype.numbers!.f0MedianHz, b = calm.numbers!.f0MedianHz;
    if (a && b) medianSt.push(12 * Math.log2(a / b));
  }
  console.log(`hype − calm (per line, averaged over ${pairs.get("seconds")?.length ?? 0}): ${METRICS.map(metric => `${metric} ${fixed(average(pairs.get(metric) ?? []), 2)}`).join(", ")}`);
}

// The numbers (no audio, no words) for comparing runs.
fs.writeFileSync(path.join(outDir, "takes.json"), JSON.stringify(takes.map(take => ({ ...take, kind: LINES[take.line].kind })), null, 1));

const failed = takes.filter(take => !take.ok);
console.log(`\n${takes.length} lines, ${failed.length} failed (${failed.map(take => `${take.style} ${take.line + 1}: ${take.reason}`).join(", ") || "none"}); about $${spentUsd.toFixed(3)} spent${stopped ? `; stopped at the $${maxUsd} limit` : ""}`);

// What "clearly livelier" means, line for line against calm, averaged: a
// higher voice, plus either wider pitch swings or more volume. A take varies a
// lot (calm alone moved about 2 semitones between runs), so compare styles in
// the same run. Measured 2026-12-23, same-run pairs: production's first hype
// (the mini model) +0.1 st, range +0.6 st, loudness 0.0 dB on marin; the
// new hype +4.2 st, range +2.3 st, +0.5 dB on marin and +5.3 st,
// range -1.5 st, +2.2 dB on verse (two takes of six lines each).
const HYPE_MUST = { medianSemitones: 1.5, f0SpanSemitones: 1, rmsDb: 1 };
let livelier = true;
if (pairs.size) {
  const higher = average(medianSt);
  const span = average(pairs.get("f0SpanSemitones") ?? []);
  const louder = average(pairs.get("rmsDb") ?? []);
  livelier = higher >= HYPE_MUST.medianSemitones && (span >= HYPE_MUST.f0SpanSemitones || louder >= HYPE_MUST.rmsDb);
  const signed = (value: number, digits = 1) => `${value >= 0 ? "+" : ""}${fixed(value, digits)}`;
  console.log(`hype is ${livelier ? "" : "NOT "}clearly livelier: pitch ${signed(higher, 2)} st (needs +${HYPE_MUST.medianSemitones}), and range ${signed(span)} st (+${HYPE_MUST.f0SpanSemitones}) or loudness ${signed(louder)} dB (+${HYPE_MUST.rmsDb})`);
}
if (failed.length || stopped || !livelier) process.exit(1);
