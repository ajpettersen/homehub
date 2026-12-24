// What the speech gate costs (lib/voiceSpeech.ts synthesizeSpeech: streamed
// audio goes out only behind transcript words that match the line, a 0.3 s
// lead plus 0.4 s a word). Against test/fake-openai.mjs, through the real
// Realtime client, for each way the transcript can arrive against the audio:
//
//   FAKE_SPEECH_TEXT=before node artifacts/api-server/test/fake-openai.mjs &   # or after, late
//   AI_INTEGRATIONS_OPENAI_BASE_URL=https://127.0.0.1:5074/v1 AI_INTEGRATIONS_OPENAI_API_KEY=fake \
//   NODE_TLS_REJECT_UNAUTHORIZED=0 pnpm --filter @workspace/api-server run sim:speech-gate
//
// For each line: when the first audio arrived from the model, when the gate
// first let audio out (the difference is what the gate costs the first
// word), and how long playback started at the first release would have
// waited for audio the gate was still holding (stalls mid-line).
// SIM_STYLE=hype runs it in Homie's hype style (the same gate; the fake's
// audio doesn't change with the delivery note, real OpenAI's does).

import { openRealtimeLink } from "@workspace/integrations-openai-ai-server";
import { isSpeechStyle, synthesizeSpeech, type ConnectRealtime } from "../src/lib/voiceSpeech";

const RUNS = Number(process.env.SIM_RUNS ?? 5);
const STYLE = isSpeechStyle(process.env.SIM_STYLE) ? process.env.SIM_STYLE : "calm";
const LINES = [
  "Soccer practice is at four today.",
  "Timer set for 10 minutes.",
  "Holden, take your library book.",
  "It's 30 degrees and sunny, with snow likely after dinner.",
];
const BYTES_PER_MS = 48;

interface Sample { firstAudio: number; firstRelease: number; stallMs: number }

async function once(line: string): Promise<Sample> {
  const t0 = performance.now();
  let firstAudio: number | null = null;
  const connect: ConnectRealtime = async (model, timeoutMs) => {
    const link = await openRealtimeLink(model, timeoutMs);
    return {
      send: event => link.send(event),
      onError: handler => link.onError(handler),
      close: () => link.close(),
      onEvent: handler => link.onEvent(event => {
        if (event.type === "response.output_audio.delta" && firstAudio === null) firstAudio = performance.now() - t0;
        handler(event);
      }),
    };
  };
  const releases: Array<{ at: number; bytes: number }> = [];
  let total = 0;
  await synthesizeSpeech(connect, line, { voice: "marin", style: STYLE }, undefined, pcm => {
    total += pcm.length;
    releases.push({ at: performance.now() - t0, bytes: total });
  });
  if (firstAudio === null || releases.length === 0) throw new Error("no audio");
  // Playback from the first release: it stalls whenever it catches up with what's been let out.
  let clock = releases[0].at;
  let played = 0;
  let stallMs = 0;
  for (let i = 1; i < releases.length; i++) {
    const available = releases[i - 1].bytes;
    const runsOutAt = clock + (available - played) / BYTES_PER_MS;
    if (releases[i].at > runsOutAt) {
      stallMs += releases[i].at - runsOutAt;
      played = available;
    } else {
      played += (releases[i].at - clock) * BYTES_PER_MS;
    }
    clock = releases[i].at;
  }
  return { firstAudio, firstRelease: releases[0].at, stallMs };
}

const median = (values: number[]) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

const order = process.env.FAKE_SPEECH_TEXT ?? "(as the fake was started)";
console.log(`transcript ${order}, ${RUNS} runs per line`);
const costs: number[] = [];
for (const line of LINES) {
  const samples: Sample[] = [];
  for (let run = 0; run < RUNS; run++) samples.push(await once(line));
  const cost = samples.map(sample => sample.firstRelease - sample.firstAudio);
  costs.push(...cost);
  console.log(
    `${line.slice(0, 40).padEnd(40)}  first audio ${median(samples.map(s => s.firstAudio)).toFixed(0)} ms,`
    + ` first let out ${median(samples.map(s => s.firstRelease)).toFixed(0)} ms (gate +${median(cost).toFixed(0)} ms),`
    + ` stalls ${median(samples.map(s => s.stallMs)).toFixed(0)} ms`,
  );
}
console.log(`gate cost to the first sound: median ${median(costs).toFixed(0)} ms, max ${Math.max(...costs).toFixed(0)} ms`);
process.exit(0);
