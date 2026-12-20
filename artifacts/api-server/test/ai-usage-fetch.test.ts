// AI usage: the counting at the shared OpenAI client
// (@workspace/integrations-openai-ai-server, src/usage.ts). The real client
// and SDK against a local made-up OpenAI: each kind of paid answer is
// reported with its model and usage, the caller gets exactly what it would
// have, and counting can never break a call. No database, nothing paid.
// Run: pnpm --filter @workspace/api-server run test:ai-usage-rules
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";

const CHAT_USAGE = { prompt_tokens: 120, completion_tokens: 30, total_tokens: 150, prompt_tokens_details: { cached_tokens: 100 } };
const RESPONSES_USAGE = { input_tokens: 900, output_tokens: 40, total_tokens: 940, input_tokens_details: { cached_tokens: 800 } };
const seen: Array<{ path: string; type: string }> = [];
/** The slow stream: when the caller went away, and whether that was before it finished. */
const slow = { started: 0, closedAt: 0, finished: false };

const server = http.createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on("data", chunk => chunks.push(chunk as Buffer));
  req.on("end", () => {
    const raw = Buffer.concat(chunks);
    const path = req.url ?? "";
    seen.push({ path, type: String(req.headers["content-type"] ?? "") });
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (path === "/v1/chat/completions") {
      const asked = JSON.parse(raw.toString("utf8")) as { model: string; stream?: boolean; stream_options?: { include_usage?: boolean }; messages: Array<{ content: string }> };
      if (asked.messages[0]?.content === "fail") return json(500, { error: { message: "down" } });
      if (asked.messages[0]?.content === "big") return json(200, { id: "c1", object: "chat.completion", model: asked.model, choices: [{ index: 0, message: { role: "assistant", content: "x".repeat(2_200_000) }, finish_reason: "stop" }], usage: CHAT_USAGE });
      if (asked.messages[0]?.content === "slow") {
        // Twenty seconds of pieces, unless the caller hangs up.
        res.writeHead(200, { "content-type": "text/event-stream" });
        slow.started = Date.now();
        let sent = 0;
        const timer = setInterval(() => {
          sent += 1;
          res.write(`data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", model: asked.model, choices: [{ index: 0, delta: { content: "word " } }] })}\n\n`);
          if (sent >= 400) { slow.finished = true; clearInterval(timer); res.end("data: [DONE]\n\n"); }
        }, 50);
        res.on("close", () => { clearInterval(timer); slow.closedAt = Date.now(); });
        return;
      }
      if (asked.stream) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        const chunk = (delta: object | null, usage?: object) => `data: ${JSON.stringify({ id: "c1", object: "chat.completion.chunk", model: `${asked.model}-2026-07-30`, choices: delta ? [{ index: 0, delta }] : [], ...(usage ? { usage } : {}) })}\n\n`;
        res.write(chunk({ role: "assistant", content: "Hel" }));
        // Split across writes mid-line, like a real network does.
        const second = chunk({ content: "lo" });
        res.write(second.slice(0, 20));
        setTimeout(() => {
          res.write(second.slice(20));
          if (asked.stream_options?.include_usage) res.write(chunk(null, CHAT_USAGE));
          res.end("data: [DONE]\n\n");
        }, 10);
        return;
      }
      return json(200, { id: "c1", object: "chat.completion", model: `${asked.model}-2026-07-30`, choices: [{ index: 0, message: { role: "assistant", content: "Hello" }, finish_reason: "stop" }], usage: CHAT_USAGE });
    }
    if (path === "/v1/responses") {
      return json(200, {
        id: "r1", object: "response", model: "gpt-6.1-terra", status: "completed",
        output: [{ type: "web_search_call", id: "w1", status: "completed" }, { type: "web_search_call", id: "w2", status: "completed" }, { type: "message", id: "m1", role: "assistant", status: "completed", content: [{ type: "output_text", text: "Found it.", annotations: [] }] }],
        usage: RESPONSES_USAGE,
      });
    }
    if (path === "/v1/audio/transcriptions") {
      assert.match(String(req.headers["content-type"]), /^multipart\/form-data/);
      return json(200, { text: "set a timer", usage: { type: "duration", seconds: 4 } });
    }
    if (path === "/v1/images/generations") return json(200, { created: 1, data: [{ b64_json: "AAAA" }] });
    if (path === "/v1/moderations") return json(200, { id: "m", model: "omni-moderation-latest", results: [{ flagged: false, categories: {}, category_scores: {} }] });
    return json(404, { error: { message: "no such route" } });
  });
});
await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
const port = (server.address() as AddressInfo).port;
process.env.AI_INTEGRATIONS_OPENAI_BASE_URL = `http://127.0.0.1:${port}/v1`;
process.env.AI_INTEGRATIONS_OPENAI_API_KEY = "test-key-not-real";

try {
  const { openai, onOpenAiUsage, countingFetch, endpointFor, readEventLine } = await import("@workspace/integrations-openai-ai-server");
  type Sample = Parameters<NonNullable<Parameters<typeof onOpenAiUsage>[0]>>[0];
  let samples: Sample[] = [];
  onOpenAiUsage(sample => { samples.push(sample); });
  // The side read finishes a moment after the caller's own.
  const settle = async (count: number) => {
    for (let tries = 0; tries < 100 && samples.length < count; tries += 1) await new Promise(resolve => setTimeout(resolve, 5));
    const got = samples;
    samples = [];
    return got;
  };
  const quiet = { maxRetries: 0 };

  // A plain chat answer: the caller gets it whole, and it's counted.
  const chat = await openai.chat.completions.create({ model: "gpt-5.6-luna", messages: [{ role: "user", content: "hi" }] }, quiet);
  assert.equal(chat.choices[0]!.message.content, "Hello");
  assert.deepEqual(await settle(1), [{ endpoint: "chat", model: "gpt-5.6-luna-2026-07-30", usage: CHAT_USAGE }]);

  // A streamed one that asks for usage: every piece reaches the caller, the last chunk's usage is counted.
  const stream = await openai.chat.completions.create({ model: "gpt-5.6-luna", messages: [{ role: "user", content: "hi" }], stream: true, stream_options: { include_usage: true } }, quiet);
  let text = "";
  for await (const chunk of stream) text += chunk.choices[0]?.delta?.content ?? "";
  assert.equal(text, "Hello");
  assert.deepEqual(await settle(1), [{ endpoint: "chat", model: "gpt-5.6-luna-2026-07-30", usage: CHAT_USAGE }]);

  // A streamed one that doesn't: still a call, with no usage (kept as unpriced, never free).
  const bare = await openai.chat.completions.create({ model: "gpt-5.6-luna", messages: [{ role: "user", content: "hi" }], stream: true }, quiet);
  for await (const _chunk of bare) { /* read to the end */ }
  assert.deepEqual(await settle(1), [{ endpoint: "chat", model: "gpt-5.6-luna-2026-07-30", usage: null }]);

  // Leaving a stream early stops OpenAI at once (no waiting for the whole answer, no paying for it),
  // and it's still a call: counted with what it had said by then.
  const leaving = await openai.chat.completions.create({ model: "gpt-5.6-luna", messages: [{ role: "user", content: "slow" }], stream: true, stream_options: { include_usage: true } }, quiet);
  const leftAt = Date.now();
  let pieces = 0;
  for await (const _chunk of leaving) { pieces += 1; if (pieces === 3) break; }
  assert.ok(Date.now() - leftAt < 3_000, "the caller isn't kept waiting for the rest");
  assert.deepEqual(await settle(1), [{ endpoint: "chat", model: "gpt-5.6-luna", usage: null }]);
  for (let tries = 0; tries < 100 && !slow.closedAt; tries += 1) await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(slow.closedAt > 0 && !slow.finished && slow.closedAt - slow.started < 5_000, "OpenAI's side was hung up on straight away");

  // So does the caller's signal, part-way through.
  slow.closedAt = 0;
  const stop = new AbortController();
  const stopped = await openai.chat.completions.create({ model: "gpt-5.6-luna", messages: [{ role: "user", content: "slow" }], stream: true }, { ...quiet, signal: stop.signal });
  // (The SDK ends the loop quietly on its own signal; either way the call is over.)
  let read = 0;
  await (async () => { for await (const _chunk of stopped) { read += 1; if (read === 2) stop.abort(); } })().catch(() => undefined);
  assert.ok(read >= 2 && read < 50);
  assert.deepEqual(await settle(1), [{ endpoint: "chat", model: "gpt-5.6-luna", usage: null }]);
  for (let tries = 0; tries < 100 && !slow.closedAt; tries += 1) await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(slow.closedAt > 0 && !slow.finished);

  // An answer bigger than the side read's cap: the caller still gets all of it; it's counted without usage.
  const big = await openai.chat.completions.create({ model: "gpt-5.6-luna", messages: [{ role: "user", content: "big" }] }, quiet);
  assert.equal(big.choices[0]!.message.content!.length, 2_200_000);
  assert.deepEqual(await settle(1), [{ endpoint: "chat", model: null, usage: null }]);

  // The Responses API, with two built-in web searches.
  const answer = await openai.responses.create({ model: "gpt-6.1-terra", input: "who won" }, quiet);
  assert.equal(answer.output_text, "Found it.");
  assert.deepEqual(await settle(1), [{ endpoint: "responses", model: "gpt-6.1-terra", usage: RESPONSES_USAGE, webSearches: 2 }]);

  // Transcription: the model and the clip's size come from the request (the answer names no model).
  const clip = new File([new Uint8Array(9_000)], "clip.ogg", { type: "audio/ogg" });
  const heard = await openai.audio.transcriptions.create({ model: "gpt-transcribe", file: clip }, quiet);
  assert.equal(heard.text, "set a timer");
  assert.deepEqual(await settle(1), [{ endpoint: "transcription", model: "gpt-transcribe", usage: { type: "duration", seconds: 4 }, audioBytes: 9_000, audioType: "audio/ogg" }]);

  // A picture: counted from the request, the megabytes of answer aren't read twice.
  const picture = await openai.images.generate({ model: "gpt-image-1-mini", prompt: "a dragon", n: 2 }, quiet);
  assert.equal(picture.data?.[0]?.b64_json, "AAAA");
  assert.deepEqual(await settle(1), [{ endpoint: "image", model: "gpt-image-1-mini", usage: null, images: 2 }]);

  // Moderation is free: not counted. A failed call isn't either.
  await openai.moderations.create({ model: "omni-moderation-latest", input: "hello" }, quiet);
  await assert.rejects(openai.chat.completions.create({ model: "gpt-5.6-luna", messages: [{ role: "user", content: "fail" }] }, quiet));
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.deepEqual(samples, []);

  // A listener that throws never breaks the call.
  onOpenAiUsage(() => { throw new Error("listener broke"); });
  const still = await openai.chat.completions.create({ model: "gpt-5.6-luna", messages: [{ role: "user", content: "hi" }] }, quiet);
  assert.equal(still.choices[0]!.message.content, "Hello");
  await new Promise(resolve => setTimeout(resolve, 20));

  // Nobody listening: nothing is cloned or read.
  onOpenAiUsage(null);
  let cloned = 0;
  const plain = countingFetch(async () => {
    const response = new Response(JSON.stringify({ model: "m", usage: CHAT_USAGE }), { headers: { "content-type": "application/json" } });
    const clone = response.clone.bind(response);
    response.clone = () => { cloned += 1; return clone(); };
    return response;
  });
  await plain(`http://127.0.0.1:${port}/v1/chat/completions`, { method: "POST", body: "{}" });
  assert.equal(cloned, 0);

  // A JSON answer is the very same Response object, untouched, and a broken body is still a counted call.
  onOpenAiUsage(sample => { samples.push(sample); });
  const original = new Response("not json at all", { headers: { "content-type": "application/json" } });
  const passed = await countingFetch(async () => original)(`http://127.0.0.1:${port}/v1/chat/completions`, { method: "POST", body: "{}" });
  assert.equal(passed, original);
  assert.equal(await passed.text(), "not json at all");
  assert.deepEqual(await settle(1), [{ endpoint: "chat", model: null, usage: null }]);
  // A stream nobody reads is never pulled: nothing piles up, nothing is counted until it's read or dropped.
  let pulled = 0;
  const idle = new ReadableStream<Uint8Array>({ pull(controller) { pulled += 1; controller.enqueue(new TextEncoder().encode("data: {}\n\n")); } }, { highWaterMark: 0 });
  const unread = await countingFetch(async () => new Response(idle, { headers: { "content-type": "text/event-stream" } }))(`http://127.0.0.1:${port}/v1/chat/completions`, { method: "POST", body: "{}" });
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(pulled, 0);
  assert.equal(unread.headers.get("content-type"), "text/event-stream");
  await unread.body!.cancel();
  assert.deepEqual(await settle(1), [{ endpoint: "chat", model: null, usage: null }]);

  // The caller's signal with no read waiting, and never read again: still counted.
  const gone = new AbortController();
  const source = new ReadableStream<Uint8Array>({
    start(controller) { gone.signal.addEventListener("abort", () => controller.error(new DOMException("aborted", "AbortError"))); },
  });
  await countingFetch(async () => new Response(source, { headers: { "content-type": "text/event-stream" } }))(`http://127.0.0.1:${port}/v1/chat/completions`, { method: "POST", body: "{}" });
  gone.abort();
  assert.deepEqual(await settle(1), [{ endpoint: "chat", model: null, usage: null }]);
  // A line that isn't an event, last and unfinished: counted, once, with what came before it.
  const odd = await countingFetch(async () => new Response('data: {"model":"gpt-5.6-luna","usage":{"prompt_tokens":3,"completion_tokens":1}}\n\ndata: null', { headers: { "content-type": "text/event-stream" } }))(`http://127.0.0.1:${port}/v1/chat/completions`, { method: "POST", body: "{}" });
  await odd.text();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(await settle(1), [{ endpoint: "chat", model: "gpt-5.6-luna", usage: { prompt_tokens: 3, completion_tokens: 1 } }]);

  // A GET, another host's path, or an error status: nothing.
  await countingFetch(async () => new Response("{}", { headers: { "content-type": "application/json" } }))(`http://127.0.0.1:${port}/v1/chat/completions`, { method: "GET" });
  await countingFetch(async () => new Response("{}", { status: 429, headers: { "content-type": "application/json" } }))(`http://127.0.0.1:${port}/v1/chat/completions`, { method: "POST", body: "{}" });
  await countingFetch(async () => new Response("{}", { headers: { "content-type": "application/json" } }))(`http://127.0.0.1:${port}/v1/models`, { method: "POST", body: "{}" });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(samples, []);

  assert.equal(endpointFor("https://api.openai.com/v1/chat/completions"), "chat");
  assert.equal(endpointFor("https://api.openai.com/v1/responses"), "responses");
  assert.equal(endpointFor("https://api.openai.com/v1/images/edits"), "image");
  assert.equal(endpointFor("https://api.openai.com/v1/moderations"), null);
  assert.equal(endpointFor("https://api.openai.com/v1/responses/resp_1/cancel"), null);
  assert.equal(endpointFor("not a url"), null);

  // The Responses API's stream puts usage in response.completed.
  const found = { model: null as string | null, usage: null as unknown, webSearches: 0 };
  readEventLine('data: {"type":"response.created","response":{"model":"gpt-6.1-terra"}}', found);
  readEventLine('data: {"type":"response.output_text.delta","delta":"the word \\"usage\\" said aloud"}', found);
  readEventLine("event: response.completed", found);
  readEventLine('data: {"type":"response.completed","response":{"model":"gpt-6.1-terra","usage":{"input_tokens":5,"output_tokens":2}}}', found);
  readEventLine("data: [DONE]", found);
  readEventLine("data: {broken", found);
  assert.deepEqual(found, { model: "gpt-6.1-terra", usage: { input_tokens: 5, output_tokens: 2 }, webSearches: 0 });

  assert.ok(seen.some(request => request.path === "/v1/audio/transcriptions"));
  onOpenAiUsage(null);
  console.log("ai-usage-fetch: all checks passed");
} finally {
  server.close();
}
