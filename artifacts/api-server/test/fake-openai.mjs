// A fake OpenAI for trying the wall screen's voice locally, with no key and
// no cost: Realtime speech (WebSocket), moderation, transcription, the
// Responses API, and Anthropic's Messages API (for VOICE_BRAIN=claude, with
// ANTHROPIC_BASE_URL=https://127.0.0.1:5074 and any ANTHROPIC_API_KEY), with
// roughly real timings so latency can be measured.
//
//   node artifacts/api-server/test/fake-openai.mjs            # https://127.0.0.1:5074
//   AI_INTEGRATIONS_OPENAI_BASE_URL=https://127.0.0.1:5074/v1 \
//   NODE_TLS_REJECT_UNAUTHORIZED=0 (local only: the certificate is self-signed)
//
// The OpenAI SDK always opens Realtime with wss, so this serves TLS with a
// throwaway self-signed certificate made at start. FAKE_OPENAI_TRANSCRIPT
// sets what /audio/transcriptions "heard" (default "what time is it").
// Moderation flags any text containing "flagme".
// Timings (ms) are environment variables too: FAKE_SPEECH_FIRST_MS (first
// audio, default 450), FAKE_TRANSCRIBE_MS (default 700), FAKE_RESPONSES_MS
// (default 1200), FAKE_MODERATION_MS (default 150), FAKE_CONNECT_MS (the
// Realtime WebSocket handshake, default 200). Chat completions return a
// made-up recipe (for the recipe photo reader), streamed or not:
// FAKE_CHAT_FIRST_MS (default 1500) then FAKE_CHAT_TOKENS_PER_SECOND (120).
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer } from "node:https";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
// ws comes with the openai package (its Realtime WebSocket client needs it).
const requireFromOpenAI = createRequire(createRequire(join(here, "../../../lib/integrations-openai-ai-server/package.json")).resolve("openai"));
const { WebSocketServer } = requireFromOpenAI("ws");

const PORT = Number(process.env.FAKE_OPENAI_PORT ?? 5074);
const ms = (name, fallback) => Number(process.env[name] ?? fallback);
const FIRST_AUDIO_MS = ms("FAKE_SPEECH_FIRST_MS", 450);
const TRANSCRIBE_MS = ms("FAKE_TRANSCRIBE_MS", 700);
const RESPONSES_MS = ms("FAKE_RESPONSES_MS", 1200);
const MODERATION_MS = ms("FAKE_MODERATION_MS", 150);
const CONNECT_MS = ms("FAKE_CONNECT_MS", 200);
// Chat completions (the recipe photo reader): wait before the first token, then tokens per second.
const CHAT_FIRST_MS = ms("FAKE_CHAT_FIRST_MS", 1500);
const CHAT_TOKENS_PER_SECOND = ms("FAKE_CHAT_TOKENS_PER_SECOND", 120);
const FAKE_RECIPE = JSON.stringify({
  isRecipe: true, name: "Grandma's banana bread",
  ingredients: [
    { name: "ripe bananas", quantity: "3", category: "Produce" },
    { name: "flour", quantity: "1 1/2 cups", category: "Pantry" },
    { name: "sugar", quantity: "3/4 cup", category: "Pantry" },
    { name: "butter, melted", quantity: "1/3 cup", category: "Dairy" },
    { name: "egg", quantity: "1", category: "Dairy" },
    { name: "baking soda", quantity: "1 tsp", category: "Pantry" },
  ],
  instructions: ["Heat the oven to 350°F and butter a loaf pan.", "Mash the bananas, then stir in the butter, sugar and egg.", "Mix in the baking soda and flour until just combined.", "Bake 55 to 60 minutes, until a toothpick comes out clean."],
  servings: 8, prepMinutes: 15, cookMinutes: 60, confidence: 0.86, warnings: ["The oven temperature was partly hidden."],
});
const RATE = 24_000;
// The real model makes audio about 3x faster than it plays.
const MAKE_SPEED = 3;
const SECONDS_PER_WORD = 0.36;

const dir = mkdtempSync(join(tmpdir(), "fake-openai-"));
execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", join(dir, "key.pem"), "-out", join(dir, "cert.pem"), "-days", "2", "-subj", "/CN=127.0.0.1", "-addext", "subjectAltName=IP:127.0.0.1,DNS:localhost"], { stdio: "ignore" });

const sleep = wait => new Promise(resolve => setTimeout(resolve, wait));
const json = (res, status, body) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};
const readBody = req => new Promise(resolve => {
  const chunks = [];
  req.on("data", chunk => chunks.push(chunk));
  req.on("end", () => resolve(Buffer.concat(chunks)));
});

/** A soft vowel-ish tone, so it's obvious in the browser that audio played. */
function tone(seconds, pitch) {
  const samples = Math.round(seconds * RATE);
  const pcm = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) {
    const t = i / RATE;
    const envelope = Math.min(1, i / 400, (samples - i) / 400);
    pcm.writeInt16LE(Math.round(envelope * 5000 * (Math.sin(2 * Math.PI * pitch * t) + 0.3 * Math.sin(4 * Math.PI * pitch * t))), i * 2);
  }
  return pcm;
}

const server = createServer({ key: readFileSync(join(dir, "key.pem")), cert: readFileSync(join(dir, "cert.pem")) }, async (req, res) => {
  const url = new URL(req.url, `https://127.0.0.1:${PORT}`);
  const body = await readBody(req);
  if (req.method === "POST" && url.pathname === "/v1/moderations") {
    await sleep(MODERATION_MS);
    const input = JSON.parse(body.toString() || "{}").input ?? [];
    const list = Array.isArray(input) ? input : [input];
    // Anything with "flagme" in it is flagged, to try what happens then.
    return json(res, 200, { id: "modr-fake", model: "omni-moderation-latest", results: list.map(text => ({ flagged: /flagme/i.test(String(text)), categories: {}, category_scores: {} })) });
  }
  if (req.method === "POST" && url.pathname === "/v1/audio/transcriptions") {
    await sleep(TRANSCRIBE_MS);
    return json(res, 200, { text: process.env.FAKE_OPENAI_TRANSCRIPT ?? "what time is it" });
  }
  if (req.method === "POST" && url.pathname === "/v1/responses") {
    await sleep(RESPONSES_MS);
    const text = "Sure! Soccer practice is at four, so leave by three thirty.";
    return json(res, 200, {
      id: "resp_fake", object: "response", status: "completed", model: "fake",
      output: [{ type: "message", id: "msg_fake", role: "assistant", status: "completed", content: [{ type: "output_text", text, annotations: [] }] }],
      output_text: text,
      usage: { input_tokens: 1000, output_tokens: 30, total_tokens: 1030 },
    });
  }
  if (req.method === "POST" && url.pathname === "/v1/chat/completions") {
    const request = JSON.parse(body.toString() || "{}");
    console.log(`chat: ${request.model}, reasoning ${request.reasoning_effort ?? "default"}, stream ${!!request.stream}, ${Math.round(body.length / 1024)} KB`);
    await sleep(CHAT_FIRST_MS);
    // Get-ready ideas from the calendar (lib/calendarSuggestions.ts): "Pack for the
    // cabin" for any event with "cabin" or "trip" in its title, nothing for the rest.
    if (request.response_format?.json_schema?.name === "prep_ideas") {
      const user = JSON.parse(request.messages?.at(-1)?.content ?? "{}");
      const kids = (user.people ?? []).filter(person => person.role === "kid").map(person => person.id);
      const events = (user.events ?? []).filter(event => /cabin|trip/i.test(event.title ?? "")).map(event => ({
        n: event.n,
        ideas: [
          { title: "Pack for the cabin", for: "kids", memberIds: kids },
          { title: "Buy groceries for the weekend", for: "parents", memberIds: [] },
        ],
      }));
      return json(res, 200, { id: "chatcmpl-fake", object: "chat.completion", model: request.model, choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: JSON.stringify({ events }) } }] });
    }
    const pieces = FAKE_RECIPE.match(/.{1,4}/gs) ?? [];
    if (!request.stream) {
      await sleep((pieces.length / CHAT_TOKENS_PER_SECOND) * 1000);
      return json(res, 200, { id: "chatcmpl-fake", object: "chat.completion", model: request.model, choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: FAKE_RECIPE } }] });
    }
    res.writeHead(200, { "content-type": "text/event-stream" });
    for (const piece of pieces) {
      res.write(`data: ${JSON.stringify({ id: "chatcmpl-fake", object: "chat.completion.chunk", model: request.model, choices: [{ index: 0, delta: { content: piece }, finish_reason: null }] })}\n\n`);
      await sleep(1000 / CHAT_TOKENS_PER_SECOND);
    }
    res.write(`data: ${JSON.stringify({ id: "chatcmpl-fake", object: "chat.completion.chunk", model: request.model, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] })}\n\n`);
    res.end("data: [DONE]\n\n");
    return;
  }
  if (req.method === "POST" && url.pathname === "/v1/messages") {
    // Anthropic's Messages API, for VOICE_BRAIN=claude (ANTHROPIC_BASE_URL=https://127.0.0.1:5074).
    await sleep(RESPONSES_MS);
    const request = JSON.parse(body.toString() || "{}");
    const last = request.messages?.at(-1);
    const answeredTools = Array.isArray(last?.content) && last.content.some(block => block.type === "tool_result");
    console.log(`messages: ${request.model}, ${request.tools?.length ?? 0} tools, thinking ${request.thinking?.type ?? "adaptive"}, effort ${request.output_config?.effort ?? "default"}, ${request.messages?.length} messages`);
    return json(res, 200, {
      id: "msg_fake", type: "message", role: "assistant", model: request.model, stop_reason: "tool_use", stop_sequence: null,
      content: [{ type: "tool_use", id: "toolu_fake", name: "say", input: { reply: answeredTools ? "Done." : "Sure! Soccer practice is at four, so leave by three thirty.", kind: "household" } }],
      usage: { input_tokens: 1200, output_tokens: 40, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    });
  }
  json(res, 404, { error: { message: `fake-openai has no ${req.method} ${url.pathname}` } });
});

const wss = new WebSocketServer({ server, path: "/v1/realtime", verifyClient: (_info, accept) => setTimeout(() => accept(true), CONNECT_MS) });
wss.on("connection", socket => {
  let line = "";
  const send = event => socket.readyState === 1 && socket.send(JSON.stringify(event));
  send({ type: "session.created", session: {} });
  socket.on("message", async raw => {
    const event = JSON.parse(raw.toString());
    if (event.type === "conversation.item.create") {
      const text = event.item?.content?.[0]?.text ?? "";
      line = text.replace(/^<read>|<\/read>$/g, "");
    }
    if (event.type !== "response.create") return;
    const started = Date.now();
    await sleep(FIRST_AUDIO_MS);
    const words = line.split(/\s+/).filter(Boolean);
    let pitch = 180;
    for (const word of words) {
      const seconds = SECONDS_PER_WORD + word.length * 0.02;
      const audio = tone(seconds, pitch);
      pitch = pitch === 180 ? 210 : 180;
      // Real deltas are ~100 ms of audio each.
      for (let at = 0; at < audio.length; at += 4_800) {
        send({ type: "response.output_audio.delta", delta: audio.subarray(at, at + 4_800).toString("base64") });
      }
      send({ type: "response.output_audio_transcript.delta", delta: `${word} ` });
      await sleep((seconds * 1000) / MAKE_SPEED);
    }
    send({ type: "response.output_audio_transcript.done", transcript: line });
    send({ type: "response.done", response: { status: "completed", usage: { output_tokens: 20 + words.length * 6 } } });
    console.log(`realtime: ${words.length} words in ${Date.now() - started} ms`);
  });
  socket.on("error", () => undefined);
});

server.listen(PORT, "127.0.0.1", () => console.log(`fake OpenAI on https://127.0.0.1:${PORT}/v1`));
