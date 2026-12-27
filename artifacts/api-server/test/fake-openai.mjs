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
// Realtime WebSocket handshake, default 200). FAKE_SPEECH_TEXT sets when
// each word's transcript arrives against its audio: "after" (default: the
// word's audio, then "word "), "before" (" word" first, then its audio, with
// a leading space like OpenAI's deltas) or "late" (" word" only after the
// next word's audio; test/speech-gate.sim.ts measures what each costs).
// FAKE_SPEECH_PAD_MS (default 0) puts that much silence before and after each
// line's words, as a real voice does. Each voice has its own pitch.
// Chat completions return a
// made-up recipe (for the recipe photo reader), streamed or not:
// FAKE_CHAT_FIRST_MS (default 1500) then FAKE_CHAT_TOKENS_PER_SECOND (120).
// Messages (Claude) answer with a say call, streamed (server-sent events,
// the tool input in small pieces, as eager_input_streaming sends it) or
// whole: FAKE_CLAUDE_FIRST_MS (default 900) to the first token, plus
// FAKE_CLAUDE_THINKING_MS (default 0) unless thinking is disabled, then
// FAKE_CLAUDE_TOKENS_PER_SECOND (150, about 4 characters a token).
// FAKE_CLAUDE_REPLY sets what it says; a request with max_tokens 0 (the
// cache warm-up) answers at once with no content. A first round whose
// request matches FAKE_CLAUDE_LOOKUP (a regular expression, default
// "did the \w+ win", case-insensitive; empty for never) answers with a
// look_up_online call instead (needs "current", the question in pieces, no
// eager streaming but the same pace), so test/voice-first-sound.sim.ts can
// time when "Let me look that up." goes out.
// Realtime transcription (/v1/realtime?intent=transcription, the wall
// screen's live stream): each commit is answered after FAKE_LIVE_MS (default
// 250) with the next "|"-separated part of FAKE_LIVE_TRANSCRIPT (default
// FAKE_OPENAI_TRANSCRIPT, all in the first segment; later ones are empty).
// FAKE_LIVE_MODE=refuse answers the session settings with an error,
// silent never answers a commit.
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
const CLAUDE_FIRST_MS = ms("FAKE_CLAUDE_FIRST_MS", 900);
const CLAUDE_THINKING_MS = ms("FAKE_CLAUDE_THINKING_MS", 0);
const CLAUDE_TOKENS_PER_SECOND = ms("FAKE_CLAUDE_TOKENS_PER_SECOND", 150);
const CLAUDE_REPLY = process.env.FAKE_CLAUDE_REPLY ?? "Soccer practice is at four today. Leave by three thirty so you're not late, and bring the blue jersey.";
const CLAUDE_LOOKUP = process.env.FAKE_CLAUDE_LOOKUP === "" ? null : new RegExp(process.env.FAKE_CLAUDE_LOOKUP ?? "did the \\w+ win", "i");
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
const SPEECH_TEXT = process.env.FAKE_SPEECH_TEXT ?? "after";
const SECONDS_PER_WORD = 0.36;
const PAD = Buffer.alloc(Math.round((ms("FAKE_SPEECH_PAD_MS", 0) / 1000) * RATE) * 2);
const VOICE_PITCH = { cedar: 110, ash: 125, echo: 130, coral: 235, marin: 200 };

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
    const request = JSON.parse(body.toString() || "{}");
    const last = request.messages?.at(-1);
    const answeredTools = Array.isArray(last?.content) && last.content.some(block => block.type === "tool_result");
    const thinking = request.thinking?.type !== "disabled";
    const eager = request.tools?.find(tool => tool.name === "say")?.eager_input_streaming === true;
    console.log(`messages: ${request.model}, ${request.tools?.length ?? 0} tools, thinking ${request.thinking?.type ?? "adaptive"}, effort ${request.output_config?.effort ?? "default"}, ${request.messages?.length} messages, max_tokens ${request.max_tokens}, stream ${!!request.stream}${eager ? " (eager say)" : ""}`);
    const usage = { input_tokens: 600, output_tokens: 0, cache_read_input_tokens: 4200, cache_creation_input_tokens: 0 };
    if (request.max_tokens === 0) {
      // The cache warm-up: the prompt is read and cached, nothing is written.
      await sleep(300);
      // An hour's marker on the tools or system prompt is reported the way Anthropic splits writes.
      const hour = [...(request.tools ?? []), ...(Array.isArray(request.system) ? request.system : [])].some(block => block.cache_control?.ttl === "1h");
      const cache_creation = { ephemeral_1h_input_tokens: hour ? 4200 : 0, ephemeral_5m_input_tokens: hour ? 0 : 4200 };
      return json(res, 200, { id: "msg_fake", type: "message", role: "assistant", model: request.model, stop_reason: "max_tokens", stop_sequence: null, content: [], usage: { ...usage, cache_read_input_tokens: 0, cache_creation_input_tokens: 4200, cache_creation } });
    }
    const lookup = !answeredTools && CLAUDE_LOOKUP?.test(JSON.stringify(last ?? ""));
    const input = lookup
      ? { needs: "current", question: "did the Vikings win last night" }
      : { kind: answeredTools ? "done" : "household", reply: answeredTools ? "Done." : CLAUDE_REPLY, expects_reply: false };
    const json_ = JSON.stringify(input);
    const pieces = json_.match(/.{1,4}/gs) ?? [];
    const tokenMs = 1000 / CLAUDE_TOKENS_PER_SECOND;
    const thinkingBlock = { type: "thinking", thinking: "", signature: "sig-fake" };
    const toolBlock = { type: "tool_use", id: `toolu_fake_${Date.now()}`, name: lookup ? "look_up_online" : "say", input };
    const content = thinking ? [thinkingBlock, toolBlock] : [toolBlock];
    await sleep(CLAUDE_FIRST_MS + (thinking ? CLAUDE_THINKING_MS : 0));
    if (!request.stream) {
      await sleep(pieces.length * tokenMs);
      return json(res, 200, { id: "msg_fake", type: "message", role: "assistant", model: request.model, stop_reason: "tool_use", stop_sequence: null, content, usage: { ...usage, output_tokens: pieces.length } });
    }
    res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
    const send = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    send("message_start", { message: { id: "msg_fake", type: "message", role: "assistant", model: request.model, content: [], stop_reason: null, stop_sequence: null, usage: { ...usage, output_tokens: 1 } } });
    let index = 0;
    if (thinking) {
      send("content_block_start", { index, content_block: { type: "thinking", thinking: "", signature: "" } });
      send("content_block_delta", { index, delta: { type: "signature_delta", signature: thinkingBlock.signature } });
      send("content_block_stop", { index });
      index++;
    }
    send("content_block_start", { index, content_block: { ...toolBlock, input: {} } });
    for (const piece of pieces) {
      send("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: piece } });
      await sleep(tokenMs);
    }
    send("content_block_stop", { index });
    send("message_delta", { delta: { stop_reason: "tool_use", stop_sequence: null }, usage: { output_tokens: pieces.length } });
    send("message_stop", {});
    res.end();
    return;
  }
  json(res, 404, { error: { message: `fake-openai has no ${req.method} ${url.pathname}` } });
});

const LIVE_MS = ms("FAKE_LIVE_MS", 250);
const wss = new WebSocketServer({ server, path: "/v1/realtime", verifyClient: (_info, accept) => setTimeout(() => accept(true), CONNECT_MS) });
wss.on("connection", (socket, request) => {
  if (new URL(request.url ?? "/", "https://fake").searchParams.get("intent") === "transcription") return transcription(socket);
  let line = "";
  let voicePitch = 180;
  const send = event => socket.readyState === 1 && socket.send(JSON.stringify(event));
  send({ type: "session.created", session: {} });
  socket.on("message", async raw => {
    const event = JSON.parse(raw.toString());
    if (event.type === "session.update") voicePitch = VOICE_PITCH[event.session?.audio?.output?.voice] ?? 180;
    if (event.type === "conversation.item.create") {
      const text = event.item?.content?.[0]?.text ?? "";
      line = text.replace(/^<read>|<\/read>$/g, "");
    }
    if (event.type !== "response.create") return;
    const started = Date.now();
    await sleep(FIRST_AUDIO_MS);
    const words = line.split(/\s+/).filter(Boolean);
    let pitch = voicePitch;
    let held = null;
    for (const [index, word] of words.entries()) {
      const seconds = SECONDS_PER_WORD + word.length * 0.02;
      const audio = Buffer.concat([...(index === 0 ? [PAD] : []), tone(seconds, pitch), ...(index === words.length - 1 ? [PAD] : [])]);
      pitch = pitch === voicePitch ? voicePitch * 7 / 6 : voicePitch;
      const text = index === 0 ? word : ` ${word}`;
      if (SPEECH_TEXT === "before") send({ type: "response.output_audio_transcript.delta", delta: text });
      // Real deltas are ~100 ms of audio each.
      for (let at = 0; at < audio.length; at += 4_800) {
        send({ type: "response.output_audio.delta", delta: audio.subarray(at, at + 4_800).toString("base64") });
      }
      if (SPEECH_TEXT === "after") send({ type: "response.output_audio_transcript.delta", delta: `${word} ` });
      if (SPEECH_TEXT === "late") {
        if (held !== null) send({ type: "response.output_audio_transcript.delta", delta: held });
        held = text;
      }
      await sleep((seconds * 1000) / MAKE_SPEED);
    }
    if (held !== null) send({ type: "response.output_audio_transcript.delta", delta: held });
    send({ type: "response.output_audio_transcript.done", transcript: line });
    send({ type: "response.done", response: { status: "completed", usage: { output_tokens: 20 + words.length * 6 } } });
    console.log(`realtime: ${words.length} words in ${Date.now() - started} ms`);
  });
  socket.on("error", () => undefined);
});

// A Realtime transcription session: counts the audio appended, answers each commit with a segment.
function transcription(socket) {
  const send = event => socket.readyState === 1 && socket.send(JSON.stringify(event));
  const parts = (process.env.FAKE_LIVE_TRANSCRIPT ?? process.env.FAKE_OPENAI_TRANSCRIPT ?? "what time is it").split("|");
  let bytes = 0, commits = 0, uncommitted = 0;
  send({ type: "session.created", session: {} });
  socket.on("message", raw => {
    const event = JSON.parse(raw.toString());
    if (event.type === "session.update") {
      const input = event.session?.audio?.input;
      if (process.env.FAKE_LIVE_MODE === "refuse" || event.session?.type !== "transcription" || input?.transcription?.model !== "gpt-live-transcribe") {
        send({ type: "error", error: { code: "invalid_value", message: "fake refuses this session" } });
        return;
      }
      send({ type: "session.updated", session: event.session });
    }
    if (event.type === "input_audio_buffer.append") {
      const length = Buffer.from(event.audio ?? "", "base64").length;
      bytes += length;
      uncommitted += length;
    }
    if (event.type === "input_audio_buffer.commit") {
      if (uncommitted < 4_800) return send({ type: "error", error: { code: "input_audio_buffer_commit_empty", message: "buffer too small" } });
      uncommitted = 0;
      const itemId = `item_${++commits}`;
      send({ type: "input_audio_buffer.committed", item_id: itemId });
      if (process.env.FAKE_LIVE_MODE === "silent") return;
      const text = parts[commits - 1] ?? "";
      setTimeout(() => send({ type: "conversation.item.input_audio_transcription.completed", item_id: itemId, content_index: 0, transcript: text }), LIVE_MS);
    }
  });
  socket.on("close", () => console.log(`live transcription: ${(bytes / 48_000).toFixed(1)} s of audio, ${commits} commits`));
  socket.on("error", () => undefined);
}

server.listen(PORT, "127.0.0.1", () => console.log(`fake OpenAI on https://127.0.0.1:${PORT}/v1`));
