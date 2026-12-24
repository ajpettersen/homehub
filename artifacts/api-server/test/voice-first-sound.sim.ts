// How soon the wall screen's first word of an AI answer can be heard, before
// and after speaking early (an answer's first sentence while Claude writes
// the rest), through the real code against test/fake-openai.mjs: the
// Anthropic SDK streaming from the fake's Messages API, the voice loop
// (lib/voiceAi.ts), moderation through the OpenAI SDK, and the Realtime
// speech maker (lib/voiceSpeech.ts synthesizeSpeech, which lets audio out
// only behind words that match the line).
//
//   node artifacts/api-server/test/fake-openai.mjs &        # FAKE_* timings, see the file
//   AI_INTEGRATIONS_OPENAI_BASE_URL=https://127.0.0.1:5074/v1 AI_INTEGRATIONS_OPENAI_API_KEY=fake \
//   ANTHROPIC_BASE_URL=https://127.0.0.1:5074 ANTHROPIC_API_KEY=fake NODE_TLS_REJECT_UNAUTHORIZED=0 \
//   pnpm --filter @workspace/api-server run sim:voice-first-sound
//
// It starts at the moment the AI step starts (the household data is warm)
// and ends when the first sound could play on the tablet. Then a lookup
// turn ("did the Vikings win last night", which the fake answers with a
// look_up_online call): when "Let me look that up." reaches the screen,
// at the round's end (before) or as the lookup starts (after). The screen
// keeps that line's sound once said (lib/kioskSpeechMemory.ts), so its first
// sound follows at once. Each side of the
// tablet's link is SIM_LINK_MS (default 80). Words in hand after speech
// ends (the end-of-turn wait plus transcription) come before this and are
// the same either way: see artifacts/home-hub-web/dev/voice-turn-sim.mjs.

import { openai, openRealtimeLink } from "@workspace/integrations-openai-ai-server";
import { VOICE_AI_TIMEOUT_MS, VOICE_AI_TOOLS, runVoiceAi, type VoiceAiClient, type VoiceAiContext } from "../src/lib/voiceAi";
import { VOICE_CLAUDE_MAX_TOKENS, anthropicClient, claudeBrain } from "../src/lib/voiceBrain";
import { speechParts, synthesizeSpeech } from "../src/lib/voiceSpeech";

const LINK_MS = Number(process.env.SIM_LINK_MS ?? 80);
const RUNS = Number(process.env.SIM_RUNS ?? 6);
const context: VoiceAiContext = {
  dateLabel: "Thursday, December 10, 2026", localTime: "16:50", family: ["Emmy", "Sam"],
  events: [{ dayLabel: "Today", title: "Soccer practice", start: "4 PM", end: null, allDay: false, calendar: "Kids" }],
  meals: [], chores: [], reminders: [], weather: null,
  music: { status: "ok", nowPlaying: null, speakers: [], playlists: [] }, timers: [],
  generalQuestions: true, webLookups: false,
};
const client = openai as unknown as VoiceAiClient;

/** Starts making a line's audio; resolves with when its first sound was let out (ms since `t0`), or null. */
function firstAudio(text: string, t0: number, gate: Promise<boolean>): Promise<number | null> {
  return new Promise(resolve => {
    let heard = false;
    let made: number | null = null;
    const done = (at: number | null) => { if (!heard) { heard = true; resolve(at); } };
    let finished = false;
    void synthesizeSpeech(openRealtimeLink, speechParts(text)[0], { voice: "marin", style: "calm" }, undefined, () => {
      if (made === null) made = performance.now() - t0;
    }).then(() => undefined, err => { if (process.env.SIM_DEBUG) console.error("speech failed", err); }).finally(() => { finished = true; });
    // Nothing is heard before the line passes moderation.
    void gate.then(async ok => {
      if (!ok) return done(null);
      while (made === null) {
        if (finished) return done(null);
        await new Promise(r => setTimeout(r, 5));
        if (heard) return;
      }
      done(Math.max(made, performance.now() - t0));
    });
  });
}

interface Sample { answerAtScreen: number; firstSound: number; modelMs: number; earlyMs: number | null; gapMs: number }

async function once(stream: boolean): Promise<Sample> {
  const brain = claudeBrain(anthropicClient(), { model: "claude-haiku-5-5", tools: VOICE_AI_TOOLS, maxOutputTokens: VOICE_CLAUDE_MAX_TOKENS, timeoutMs: VOICE_AI_TIMEOUT_MS, stream });
  const t0 = performance.now();
  let audio: Promise<number | null> | null = null;
  let restAudio: Promise<number | null> | null = null;
  let answerAt: number | null = null;
  let earlyMs: number | null = null;
  const result = await runVoiceAi(client, "when is soccer", context, [], async () => ({ ok: true, result: "Done." }), {
    brain,
    // Before: the whole reply's audio starts once it's written, alongside moderation (speak-ahead).
    // After: the first part's at once; the rest's when the whole is written.
    onDraft: (draft, passes) => {
      if (audio) restAudio = firstAudio(draft, t0, passes);
      else audio = firstAudio(draft, t0, passes);
    },
    ...(stream ? {
      onEarly: (_part: string, passes: Promise<boolean>) => {
        earlyMs = performance.now() - t0;
        audio = firstAudio(_part, t0, passes);
        // The route answers the screen the moment the part passes.
        void passes.then(ok => { if (ok) answerAt ??= performance.now() - t0; });
      },
    } : {}),
  });
  answerAt ??= performance.now() - t0;
  const made = await (audio ?? Promise.resolve(null));
  const answerAtScreen = answerAt + LINK_MS;
  // The screen then asks /speak-stream (one more trip) and plays what comes back.
  const firstSound = Math.max(answerAtScreen + 2 * LINK_MS, (made ?? Infinity) + LINK_MS);
  // A gap between the part and the rest: the part's length in sound, against when the rest could play.
  let gapMs = 0;
  if (result.firstPart && restAudio) {
    const rest = await restAudio as number | null;
    const partSeconds = result.firstPart.split(/\s+/).length * 0.36 / 1.1;
    gapMs = Math.max(0, (rest ?? Infinity) + LINK_MS - (firstSound + partSeconds * 1000));
  }
  return { answerAtScreen, firstSound, modelMs: result.timings.model[0] ?? NaN, earlyMs, gapMs };
}

const median = (list: number[]) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];
const show = (label: string, samples: Sample[]) => {
  console.log(`  ${label.padEnd(26)} model round ${Math.round(median(samples.map(s => s.modelMs)))} ms; answer at the screen ${Math.round(median(samples.map(s => s.answerAtScreen)))} ms; first sound ${Math.round(median(samples.map(s => s.firstSound)))} ms${samples[0].earlyMs !== null ? `; first part written ${Math.round(median(samples.map(s => s.earlyMs ?? NaN)))} ms; gap before the rest ${Math.round(median(samples.map(s => s.gapMs)))} ms` : ""}`);
};

console.log(`From the start of the AI step to the first sound on the tablet (medians of ${RUNS}, link ${LINK_MS} ms each way):`);
await once(false); // connections warm
const before: Sample[] = [];
const after: Sample[] = [];
for (let i = 0; i < RUNS; i++) {
  before.push(await once(false));
  after.push(await once(true));
}
show("before (whole round)", before);
show("after (early first part)", after);
console.log(`  saved: ${Math.round(median(before.map(s => s.firstSound)) - median(after.map(s => s.firstSound)))} ms`);

/** A lookup turn: when the filler reaches the screen (ms from the AI step's start). */
async function lookupOnce(early: boolean): Promise<{ fillerAtScreen: number; modelMs: number; webWhy: string | undefined }> {
  const brain = claudeBrain(anthropicClient(), { model: "claude-haiku-5-5", tools: VOICE_AI_TOOLS, maxOutputTokens: VOICE_CLAUDE_MAX_TOKENS, timeoutMs: VOICE_AI_TIMEOUT_MS, stream: true });
  const t0 = performance.now();
  let fillerAt: number | null = null;
  const result = await runVoiceAi(client, "did the Vikings win last night", { ...context, webLookups: true }, [], async () => ({ ok: true, result: "Done." }), {
    brain,
    // The route says the filler when the search starts, after the round ended (the search itself isn't timed here).
    lookUpOnline: async () => {
      fillerAt ??= performance.now() - t0;
      return { kind: "answer", answer: "Yes, the Vikings won 24 to 17." };
    },
    ...(early ? { onLookup: () => { fillerAt ??= performance.now() - t0; } } : {}),
  });
  return { fillerAtScreen: (fillerAt ?? NaN) + LINK_MS, modelMs: result.timings.model[0] ?? NaN, webWhy: result.webWhy };
}

console.log(`\nA lookup turn: "Let me look that up." at the screen, from the start of the AI step (medians of ${RUNS}):`);
await lookupOnce(false);
const lookupBefore: Array<Awaited<ReturnType<typeof lookupOnce>>> = [];
const lookupAfter: typeof lookupBefore = [];
for (let i = 0; i < RUNS; i++) {
  lookupBefore.push(await lookupOnce(false));
  lookupAfter.push(await lookupOnce(true));
}
if (lookupBefore.some(sample => sample.webWhy !== "current")) console.log("  (the fake didn't answer with a lookup: is FAKE_CLAUDE_LOOKUP set to something else?)");
console.log(`  before (at the round's end)   model round ${Math.round(median(lookupBefore.map(s => s.modelMs)))} ms; filler at the screen ${Math.round(median(lookupBefore.map(s => s.fillerAtScreen)))} ms`);
console.log(`  after (as the lookup starts)  model round ${Math.round(median(lookupAfter.map(s => s.modelMs)))} ms; filler at the screen ${Math.round(median(lookupAfter.map(s => s.fillerAtScreen)))} ms`);
console.log(`  saved: ${Math.round(median(lookupBefore.map(s => s.fillerAtScreen)) - median(lookupAfter.map(s => s.fillerAtScreen)))} ms`);
process.exit(0);
