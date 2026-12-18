// Live transcription's relay (lib/liveTranscribe.ts), its limits
// (lib/voiceLimits.ts) and the socket's origin rule, with a made-up OpenAI
// link: no network, no database.
import assert from "node:assert/strict";
import { OpusDecoder } from "opus-decoder";
import {
  LIVE_RATE,
  LiveRelay,
  MIN_COMMIT_SAMPLES,
  liveDelay,
  liveOriginAllowed,
  liveSessionUpdate,
  liveTranscribeOn,
  toPcm16,
  type LiveLinkHandlers,
  type LiveSummary,
  type LiveToScreen,
} from "../src/lib/liveTranscribe";
import { LIVE_STREAM_MAX_SECONDS, SecondsBudget } from "../src/lib/voiceLimits";


const tick = () => new Promise(resolve => setImmediate(resolve));

// The switch: off unless set.
assert.equal(liveTranscribeOn({}), false);
assert.equal(liveTranscribeOn({ VOICE_LIVE_TRANSCRIBE: "0" }), false);
assert.equal(liveTranscribeOn({ VOICE_LIVE_TRANSCRIBE: "1" }), true);
assert.equal(liveTranscribeOn({ VOICE_LIVE_TRANSCRIBE: "on" }), true);
assert.equal(liveDelay({}), "low");
assert.equal(liveDelay({ VOICE_LIVE_DELAY: "minimal" }), "minimal");
assert.equal(liveDelay({ VOICE_LIVE_DELAY: "slowest" }), "low", "an unknown delay falls back");

// The session OpenAI is asked for: transcription only, our model, our own turn-taking, English.
{
  const update = liveSessionUpdate("Names: Emma.", "low") as { type: string; session: Record<string, any> };
  assert.equal(update.type, "session.update");
  assert.equal(update.session.type, "transcription");
  assert.equal(update.session.audio.input.format.type, "audio/pcm");
  assert.equal(update.session.audio.input.format.rate, 24_000);
  assert.equal(update.session.audio.input.turn_detection, null, "commits are ours, never OpenAI's");
  assert.equal(update.session.audio.input.transcription.model, "gpt-live-transcribe");
  assert.deepEqual(update.session.audio.input.transcription.languages, ["en"]);
  assert.equal(update.session.audio.input.transcription.prompt, "Names: Emma.");
  assert.equal(update.session.audio.input.transcription.delay, "low");
  assert.ok(!("output_modalities" in update.session) && !("instructions" in update.session) && !("tools" in update.session), "nothing a speech-to-speech session would use");
}

// Float samples to 16-bit little-endian PCM, clipped.
{
  const pcm = toPcm16(new Float32Array([0, 1, -1, 2, -2, 0.5]));
  assert.deepEqual([0, 1, 2, 3, 4, 5].map(i => pcm.readInt16LE(i * 2)), [0, 32767, -32768, 32767, -32768, 16384]);
}

// A seconds budget over a window.
{
  const budget = new SecondsBudget(10, 1_000);
  assert.equal(budget.left("a", 0), 10);
  budget.spend("a", 4, 0);
  budget.spend("a", 3.5, 500);
  assert.equal(budget.left("a", 600), 2.5);
  assert.equal(budget.left("b", 600), 10, "per key");
  assert.equal(budget.left("a", 1_200), 6.5, "the first spend has left the window");
  assert.equal(budget.left("a", 2_000), 10);
}

// The socket's origin: a browser on another site can't use a paired screen's cookie.
{
  assert.equal(liveOriginAllowed(undefined, ["homehub.example"], true), true, "no Origin: not a browser");
  assert.equal(liveOriginAllowed("https://homehub.example", ["homehub.example"], true), true);
  assert.equal(liveOriginAllowed("https://evil.example", ["homehub.example"], true), false);
  assert.equal(liveOriginAllowed("http://homehub.example", ["homehub.example"], true), false, "https only in production");
  assert.equal(liveOriginAllowed("https://homehub.example", [undefined, "proxy.internal, homehub.example"], true), true, "forwarded hosts");
  assert.equal(liveOriginAllowed("not a url", ["homehub.example"], true), false);
  assert.equal(liveOriginAllowed("http://localhost:5173", ["localhost:5050"], false), true, "dev: any origin");
  assert.equal(liveOriginAllowed("https://app.other", ["homehub.example"], true, ["https://app.other"]), true, "the allow-list");
}

// A real Opus packet decodes at 24 kHz (20 ms of silence: 480 samples), and a corrupt one fails.
{
  const decoder = new OpusDecoder({ channels: 1, sampleRate: 24_000 });
  await decoder.ready;
  const silence = decoder.decodeFrame(new Uint8Array([0xf8, 0xff, 0xfe]));
  assert.equal(silence.samplesDecoded, 480);
  assert.equal(silence.sampleRate, LIVE_RATE);
  const broken = decoder.decodeFrame(new Uint8Array([0x01, 0x02]));
  assert.ok(broken.errors.length > 0 || broken.samplesDecoded === 0);
  decoder.free();
}

// The relay, with a made-up link: each "packet" is one byte that stands for 20 ms of audio.
interface Harness {
  relay: LiveRelay;
  screen: LiveToScreen[];
  closed: () => boolean;
  summary: () => LiveSummary | null;
  link: { appended: number; commits: number; closed: boolean; handlers: LiveLinkHandlers | null };
  spent: () => number;
  openLink: (ok?: boolean) => void;
}
function harness(options: { secondsLeft?: number } = {}): Harness {
  const screen: LiveToScreen[] = [];
  let closed = false;
  let summary: LiveSummary | null = null;
  let spent = 0;
  let resolveLink: ((ok: boolean) => void) | null = null;
  const link = { appended: 0, commits: 0, closed: false, handlers: null as LiveLinkHandlers | null };
  let clock = 0;
  const relay = new LiveRelay({
    now: () => (clock += 10),
    decode: data => (data[0] === 0xff ? null : new Float32Array(LIVE_RATE / 50).fill(0.1)),
    openLink: handlers => {
      link.handlers = handlers;
      return new Promise((resolve, reject) => {
        resolveLink = ok => ok
          ? resolve({
            append: pcm => { link.appended += pcm.length / 2; },
            commit: () => { link.commits += 1; handlers.committed(`item_${link.commits}`); },
            close: () => { link.closed = true; },
          })
          : reject(new Error("connect_failed"));
      });
    },
    start: () => options.secondsLeft ?? LIVE_STREAM_MAX_SECONDS,
    spend: seconds => { spent += seconds; },
    toScreen: message => { screen.push(message); },
    closeScreen: () => { closed = true; },
    log: value => { summary = value; },
  });
  return {
    relay, screen, link,
    closed: () => closed,
    summary: () => summary,
    spent: () => spent,
    openLink: (ok = true) => resolveLink?.(ok),
  };
}
const packets = (h: Harness, count: number, byte = 1) => { for (let i = 0; i < count; i++) h.relay.packet(new Uint8Array([byte])); };

// Audio and a commit before OpenAI is ready are held and replayed in order; the words come back as segment 1.
{
  const h = harness();
  h.relay.text(JSON.stringify({ t: "start" }));
  packets(h, 50); // 1 s
  h.relay.text(JSON.stringify({ t: "commit", n: 1 }));
  packets(h, 10);
  assert.equal(h.link.appended, 0, "nothing goes before the link is ready");
  assert.equal(h.spent(), 0, "nothing is paid for before it goes");
  h.openLink();
  await tick();
  assert.deepEqual(h.screen[0], { t: "ready" });
  assert.equal(h.link.commits, 1);
  assert.ok(h.link.appended >= LIVE_RATE, "the held second went first");
  h.link.handlers!.completed("item_1", "  Set a timer for ten minutes. ");
  assert.deepEqual(h.screen.at(-1), { t: "text", n: 1, text: "Set a timer for ten minutes." });
  // A segment that completes before its commit is confirmed is matched when it is.
  packets(h, 20);
  h.link.handlers!.completed("item_2", "And the oven.");
  h.relay.text(JSON.stringify({ t: "commit", n: 2 }));
  assert.deepEqual(h.screen.at(-1), { t: "text", n: 2, text: "And the oven." });
  h.relay.text(JSON.stringify({ t: "end" }));
  assert.equal(h.closed(), true);
  assert.equal(h.link.closed, true);
  const summary = h.summary()!;
  assert.equal(summary.outcome, "ended");
  assert.equal(summary.commits, 2);
  assert.equal(summary.texts, 2);
  assert.ok(Math.abs(summary.audioMs - 1_600) <= 60, `audio counted: ${summary.audioMs}`);
  assert.ok(Math.abs(h.spent() - summary.audioMs / 1000) < 0.07, "every second sent is spent");
  assert.ok(!JSON.stringify(summary).includes("timer"), "no words in the log");
}

// A commit with almost nothing new isn't sent (OpenAI refuses under 100 ms): its words are empty at once.
{
  const h = harness();
  h.relay.text(JSON.stringify({ t: "start" }));
  h.openLink();
  await tick();
  packets(h, 2); // 40 ms
  assert.ok((2 * LIVE_RATE) / 50 < MIN_COMMIT_SAMPLES);
  h.relay.text(JSON.stringify({ t: "commit", n: 1 }));
  assert.equal(h.link.commits, 0);
  assert.deepEqual(h.screen.at(-1), { t: "text", n: 1, text: "" });
}

// A failed segment is passed on; the stream itself carries on.
{
  const h = harness();
  h.relay.text(JSON.stringify({ t: "start" }));
  h.openLink();
  await tick();
  packets(h, 20);
  h.relay.text(JSON.stringify({ t: "commit", n: 1 }));
  h.link.handlers!.failed("item_1");
  assert.deepEqual(h.screen.at(-1), { t: "failed", n: 1 });
  assert.equal(h.closed(), false);
}

// The cap: never more than the seconds left (here 1 s), told once, the rest dropped.
{
  const h = harness({ secondsLeft: 1 });
  h.relay.text(JSON.stringify({ t: "start" }));
  h.openLink();
  await tick();
  packets(h, 80);
  assert.equal(h.screen.filter(message => message.t === "cap").length, 1);
  h.relay.text(JSON.stringify({ t: "commit", n: 1 }));
  assert.equal(h.link.appended, LIVE_RATE, "exactly a second went");
  assert.ok(Math.abs(h.spent() - 1) < 1e-9);
}

// No seconds or transcriptions left: refused before anything opens.
{
  const h = harness({ secondsLeft: 0 });
  h.relay.text(JSON.stringify({ t: "start" }));
  assert.deepEqual(h.screen, [{ t: "limit" }]);
  assert.equal(h.closed(), true);
  assert.equal(h.link.handlers, null, "OpenAI never asked");
  assert.equal(h.summary()!.outcome, "limit");
}

// Anything off-script closes the stream: audio before start, a commit out of order, junk, an oversized packet.
for (const misstep of [
  (h: Harness) => packets(h, 1),
  (h: Harness) => { h.relay.text(JSON.stringify({ t: "start" })); h.relay.text(JSON.stringify({ t: "commit", n: 2 })); },
  (h: Harness) => { h.relay.text(JSON.stringify({ t: "start" })); h.relay.text(JSON.stringify({ t: "commit", n: 1 })); h.relay.text(JSON.stringify({ t: "commit", n: 1 })); },
  (h: Harness) => { h.relay.text(JSON.stringify({ t: "start" })); h.relay.text(JSON.stringify({ t: "start" })); },
  (h: Harness) => h.relay.text("not json"),
  (h: Harness) => h.relay.text(JSON.stringify({ t: "speak", text: "hello" })),
  (h: Harness) => { h.relay.text(JSON.stringify({ t: "start" })); h.relay.packet(new Uint8Array(2_000)); },
  (h: Harness) => h.relay.text(JSON.stringify({ t: "start", pad: "x".repeat(300) })),
]) {
  const h = harness();
  misstep(h);
  assert.equal(h.closed(), true, misstep.toString());
  assert.deepEqual(h.screen.at(-1), { t: "error" });
  assert.equal(h.summary()!.outcome, "protocol");
}

// Packets that don't decode: a few are skipped, five end it.
{
  const h = harness();
  h.relay.text(JSON.stringify({ t: "start" }));
  packets(h, 4, 0xff);
  assert.equal(h.closed(), false);
  packets(h, 1, 0xff);
  assert.equal(h.summary()!.outcome, "decode");
}

// OpenAI refusing or dropping the link ends the stream with a code, never a message.
{
  const h = harness();
  h.relay.text(JSON.stringify({ t: "start" }));
  h.openLink(false);
  await tick();
  assert.deepEqual(h.screen.at(-1), { t: "error" });
  assert.equal(h.summary()!.outcome, "link_failed");
  assert.equal(h.summary()!.code, "connect_failed");

  const broken = harness();
  broken.relay.text(JSON.stringify({ t: "start" }));
  broken.openLink();
  await tick();
  broken.link.handlers!.broken("invalid_api_key");
  assert.equal(broken.summary()!.outcome, "link_broken");
  assert.equal(broken.link.closed, true);
}

// The screen going away closes OpenAI's side; one that never started is "idle".
{
  const h = harness();
  h.relay.text(JSON.stringify({ t: "start" }));
  h.openLink();
  await tick();
  h.relay.gone();
  assert.equal(h.link.closed, true);
  assert.equal(h.summary()!.outcome, "gone");

  const idle = harness();
  idle.relay.timedOut(!idle.relay.isStarted);
  assert.equal(idle.summary()!.outcome, "idle");

  // A link that opens after the screen left is closed at once.
  const late = harness();
  late.relay.text(JSON.stringify({ t: "start" }));
  late.relay.gone();
  late.openLink();
  await tick();
  assert.equal(late.link.closed, true);
}

// Something throwing while the ready link is set up closes everything, never half open.
{
  let closed = false;
  let summary: LiveSummary | null = null;
  let linkClosed = false;
  const screen: LiveToScreen[] = [];
  const relay = new LiveRelay({
    now: () => 0,
    decode: () => new Float32Array(480),
    openLink: async () => ({ append: () => undefined, commit: () => undefined, close: () => { linkClosed = true; } }),
    start: () => 12,
    spend: () => undefined,
    toScreen: message => { if (message.t === "ready") throw new Error("socket gone"); screen.push(message); },
    closeScreen: () => { closed = true; },
    log: value => { summary = value; },
  });
  relay.text(JSON.stringify({ t: "start" }));
  await tick();
  await tick();
  assert.equal(closed, true);
  assert.equal(linkClosed, true);
  assert.equal((summary as LiveSummary | null)?.outcome, "error");
  assert.deepEqual(screen, [{ t: "error" }]);
}

console.log("voice live transcription tests passed");
