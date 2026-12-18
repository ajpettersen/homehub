// Speaking an answer's first sentence while Claude is still writing the rest
// (lib/voiceAi.ts onEarly, lib/voiceBrain.ts streaming). What must hold:
// only answers with nothing done start early; the part is moderated before
// anything of it can be heard; the rest is moderated with the whole, and if
// it fails nothing more is said; partial text never acts; and the say tool's
// streamed input is read strictly.

import assert from "node:assert/strict";
import { AI_UNAVAILABLE_REPLY, UNSUITABLE_REPLY, VOICE_AI_TOOLS, earlyPart, restAfter, runVoiceAi, speaksEarly, type VoiceAiClient, type VoiceAiContext } from "../src/lib/voiceAi";
import { VOICE_CLAUDE_MAX_TOKENS, claudeBrain, claudeStreamFrom, claudeThinkingFrom, parseSayPrefix, type ClaudeStream, type MessagesClient } from "../src/lib/voiceBrain";
import { speechParts } from "../src/lib/voiceSpeech";

let failures = 0;
async function check(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
  } catch (err) {
    failures++;
    console.error(`✗ ${name}\n`, err);
  }
}

// ---------------------------------------------------------------------------
// Reading say's input as it streams

await check("parseSayPrefix reads kind then reply, strictly", () => {
  assert.equal(parseSayPrefix(`{"kind":"household","reply":"Soccer is at`)?.reply, "Soccer is at");
  assert.equal(parseSayPrefix(`{"kind": "household", "reply": "Soccer`)?.complete, false);
  assert.equal(parseSayPrefix(`{"kind": "household", "reply": "Soccer"`)?.complete, true);
  assert.deepEqual(parseSayPrefix(`{"kind":"general","reply":"Eight.","expects_reply":false}`), { kind: "general", reply: "Eight.", complete: true });
  // Escapes, including one cut off part-way, which waits for the rest.
  assert.equal(parseSayPrefix(`{"kind":"household","reply":"She said \\"hi\\" and`)?.reply, `She said "hi" and`);
  assert.equal(parseSayPrefix(`{"kind":"household","reply":"Caf\\u00e9 at fi`)?.reply, "Café at fi");
  assert.equal(parseSayPrefix(`{"kind":"household","reply":"Caf\\u00`)?.reply, "Caf");
  assert.equal(parseSayPrefix(`{"kind":"household","reply":"line\\`)?.reply, "line");
  // Any other order or shape: nothing early.
  assert.equal(parseSayPrefix(`{"reply":"Soccer is at five.","kind":"household"`), null);
  assert.equal(parseSayPrefix(`{"kind":"household","expects_reply":false,"reply":"x`), null);
  assert.equal(parseSayPrefix(`{"kind":"House hold","reply":"x`), null);
  assert.equal(parseSayPrefix(`{"kind":"household"`), null);
});

await check("earlyPart is exactly speechParts' first part, once its end is certain", () => {
  assert.equal(earlyPart("Soccer practice is at four today. Leave by", false), "Soccer practice is at four today.");
  // The sentence's end isn't certain until something follows it.
  assert.equal(earlyPart("Soccer practice is at four today.", false), null);
  assert.equal(earlyPart("Soccer practice is at four today.", true), "Soccer practice is at four today.");
  // Under 15 characters, the first sentence isn't a part on its own.
  assert.equal(earlyPart("Sure! Soccer is at four", false), null);
  assert.equal(earlyPart("Sure! Soccer is at four today. Bring", false), "Sure! Soccer is at four today.");
  // A long first sentence is cut at its first comma (as speechParts does).
  const long = "The forecast for tomorrow is sunny in the morning, with clouds moving in by the afternoon and a chance of light snow after dark. Bring a warm coat.";
  assert.equal(earlyPart(long.slice(0, long.indexOf("Bring") + 5), false), "The forecast for tomorrow is sunny in the morning,");
  assert.equal(speechParts(long)[0], "The forecast for tomorrow is sunny in the morning,");
  // Over 200 characters with no end: wait for the whole reply.
  assert.equal(earlyPart(`${"word ".repeat(50)}and more. Then`, false), null);
  // Cleaning would change it (a link, markup): never early.
  assert.equal(earlyPart("See https://example.com for the times. Then", false), null);
  assert.equal(earlyPart("Soccer is at **four** today. Then", false), null);
  for (const reply of ["Soccer practice is at four today. Leave by three thirty so you're not late.", "Sure! Soccer is at four today, and then dinner. Tacos tonight.", "It's 28 degrees and cloudy right now, feels like 19. Bundle up."]) {
    const words = reply.split(" ");
    for (let n = 1; n <= words.length; n++) {
      const part = earlyPart(words.slice(0, n).join(" ") + (n < words.length ? " " : ""), n === words.length);
      if (!part) continue;
      // The same first part as the whole reply's, unless the rest is too short to be a part of its own
      // (then the whole reply would be one part; the screen still says the two in turn).
      assert.ok(reply.startsWith(`${part} `) || part === reply, `the reply carries on from it: ${reply}`);
      if (reply.length - part.length > 16) assert.equal(part, speechParts(reply)[0], `same first part as the whole reply's: ${reply}`);
    }
  }
});

await check("which answers start early", () => {
  const plain = { generalQuestions: true, followUp: false };
  assert.equal(speaksEarly("household", plain), true);
  assert.equal(speaksEarly("general", plain), true);
  assert.equal(speaksEarly("general", { ...plain, generalQuestions: false }), false);
  assert.equal(speaksEarly("refuse", plain), true);
  assert.equal(speaksEarly("unclear", plain), true);
  assert.equal(speaksEarly("unclear", { ...plain, followUp: true }), false, "in a follow-up, unclear stays quiet");
  assert.equal(speaksEarly("done", plain), false, "actions report after they finish");
  assert.equal(speaksEarly("not_for_me", plain), false);
  assert.equal(restAfter("Soccer is at five today. Bring water.", "Soccer is at five today."), "Bring water.");
  assert.equal(restAfter("Something else.", "Soccer is at five today."), "");
});

await check("thinking and streaming switches", () => {
  assert.equal(claudeThinkingFrom({}, "claude-haiku-5-5"), "adaptive");
  assert.equal(claudeThinkingFrom({ VOICE_CLAUDE_THINKING: "off" }, "claude-haiku-5-5"), "off");
  assert.equal(claudeThinkingFrom({ VOICE_CLAUDE_THINKING: "disabled" }, "claude-haiku-5-5"), "off");
  assert.equal(claudeThinkingFrom({ VOICE_CLAUDE_THINKING: "off" }, "claude-sonnet-5-5"), "adaptive", "Sonnet 5.5 refuses disabled thinking");
  assert.equal(claudeStreamFrom({}), true);
  assert.equal(claudeStreamFrom({ VOICE_CLAUDE_STREAM: "off" }), false);
});

// ---------------------------------------------------------------------------
// The loop, through the Claude brain with a streaming fake

type Block = { type: "tool_use"; name: string; input: Record<string, unknown> } | { type: "text"; text: string };
interface Script {
  /** One entry per round: the blocks the model writes. */
  rounds: Array<Block[] | { failAfter: number; blocks: Block[] }>;
  /** The JSON for a say written in another order (the model's mistake). */
  rawSay?: string;
}

const context: VoiceAiContext = {
  dateLabel: "Thursday, December 10, 2026",
  localTime: "16:50",
  family: ["Emmy", "Sam"],
  events: [{ dayLabel: "Today", title: "Soccer practice", start: "5:30 PM", end: "6:30 PM", allDay: false, calendar: "Kids" }],
  meals: [], chores: [], reminders: [], weather: null,
  music: { status: "ok", nowPlaying: null, speakers: ["Kitchen"], playlists: [] },
  timers: [],
  generalQuestions: true,
  webLookups: false,
};

const sayBlock = (reply: string, kind = "household", expects_reply = false): Block => ({ type: "tool_use", name: "say", input: { kind, reply, expects_reply } });
const tool = (name: string, input: Record<string, unknown>): Block => ({ type: "tool_use", name, input });

interface Run {
  early: string[];
  earlyPasses: boolean[];
  moderated: string[][];
  drafts: string[];
  ran: string[];
  /** When each early part was handed out, relative to the round's last event. */
  earlyBeforeEnd: boolean[];
}

async function run(script: Script, options: { flag?: (text: string) => boolean; moderationDown?: boolean; followUp?: boolean; heard?: string } = {}) {
  let round = 0;
  let ended = false;
  const record: Run = { early: [], earlyPasses: [], moderated: [], drafts: [], ran: [], earlyBeforeEnd: [] };
  const messages: MessagesClient = {
    messages: {
      async create() { throw new Error("streaming only"); },
      stream(): ClaudeStream {
        const step = script.rounds[round++];
        const blocks = Array.isArray(step) ? step : step.blocks;
        const failAfter = Array.isArray(step) ? Infinity : step.failAfter;
        ended = false;
        const content = blocks.map((block, i) => (block.type === "tool_use" ? { ...block, id: `toolu_${round}_${i}` } : block));
        let sent = 0;
        return {
          async *[Symbol.asyncIterator]() {
            yield { type: "message_start", message: {} } as never;
            for (const [index, block] of content.entries()) {
              if (block.type === "text") {
                yield { type: "content_block_start", index, content_block: { type: "text", text: "" } } as never;
                yield { type: "content_block_delta", index, delta: { type: "text_delta", text: block.text } } as never;
              } else {
                yield { type: "content_block_start", index, content_block: { ...block, input: {} } } as never;
                const json = block.name === "say" && script.rawSay ? script.rawSay : JSON.stringify(block.input);
                for (let at = 0; at < json.length; at += 3) {
                  if (sent++ >= failAfter) throw new Error("stream broke");
                  await new Promise(resolve => setImmediate(resolve));
                  yield { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: json.slice(at, at + 3) } } as never;
                }
              }
              yield { type: "content_block_stop", index } as never;
            }
            ended = true;
          },
          finalMessage: async () => ({ content: content as never, stop_reason: "tool_use", usage: { input_tokens: 10, output_tokens: 5 } }),
          abort() { /* nothing to stop */ },
        };
      },
    },
  };
  const client: VoiceAiClient = {
    responses: { async create() { throw new Error("not used"); } },
    moderations: {
      async create(body) {
        record.moderated.push(body.input);
        if (options.moderationDown) throw new Error("down");
        return { results: body.input.map(text => ({ flagged: options.flag?.(text) ?? false })) };
      },
    },
  };
  const brain = claudeBrain(messages, { model: "claude-haiku-5-5", tools: VOICE_AI_TOOLS, maxOutputTokens: VOICE_CLAUDE_MAX_TOKENS, timeoutMs: 6000, stream: true });
  const heard = options.heard ?? "when is soccer";
  const result = await runVoiceAi(client, heard, { ...context, followUp: options.followUp }, [], async action => {
    record.ran.push(action.type);
    return { ok: true, result: `Done: ${action.type}.` };
  }, {
    brain,
    onDraft: draft => { record.drafts.push(draft); },
    onEarly: (part, passes) => {
      record.early.push(part);
      record.earlyBeforeEnd.push(!ended);
      void passes.then(ok => record.earlyPasses.push(ok));
    },
  });
  await new Promise(resolve => setImmediate(resolve));
  return { result, record };
}

const TWO = "Soccer practice is at five thirty today. Bring the blue jersey and some water.";

await check("an answer's first sentence goes out while the rest is written", async () => {
  const { result, record } = await run({ rounds: [[sayBlock(TWO)]] });
  assert.deepEqual(record.early, ["Soccer practice is at five thirty today."]);
  assert.deepEqual(record.earlyBeforeEnd, [true], "before the round ended");
  assert.deepEqual(record.earlyPasses, [true]);
  assert.equal(result.reply, TWO);
  assert.equal(result.firstPart, "Soccer practice is at five thirty today.");
  assert.equal(result.type, "answer");
  // The part was checked on its own, then the whole; only the rest was made ahead as a draft.
  assert.deepEqual(record.moderated, [["when is soccer", "Soccer practice is at five thirty today."], ["when is soccer", TWO]]);
  assert.deepEqual(record.drafts, ["Bring the blue jersey and some water."]);
  assert.ok(result.timings.firstPart !== null);
});

await check("a one-sentence answer is the part, with no second check", async () => {
  const { result, record } = await run({ rounds: [[sayBlock("Soccer practice is at five thirty.")]] });
  assert.deepEqual(record.early, ["Soccer practice is at five thirty."]);
  assert.equal(result.reply, "Soccer practice is at five thirty.");
  assert.equal(record.moderated.length, 1);
  assert.deepEqual(record.drafts, []);
});

await check("a flagged part: nothing of it is heard, and the fixed refusal is said", async () => {
  const { result, record } = await run({ rounds: [[sayBlock("Something flagme happened at five today. And more words here.")]] }, { flag: text => /flagme/.test(text) });
  assert.deepEqual(record.earlyPasses, [false]);
  assert.equal(result.reply, UNSUITABLE_REPLY);
  assert.equal(result.type, "refused");
  assert.equal(result.firstPart, undefined);
});

await check("moderation down: nothing early is heard, and the fixed line is said", async () => {
  const { result, record } = await run({ rounds: [[sayBlock(TWO)]] }, { moderationDown: true });
  assert.deepEqual(record.earlyPasses, [false]);
  assert.equal(result.reply, AI_UNAVAILABLE_REPLY);
});

await check("a flagged rest: nothing more is said after the part", async () => {
  const { result, record } = await run({ rounds: [[sayBlock("Soccer practice is at five thirty today. And then flagme words.")]] }, { flag: text => /flagme/.test(text) });
  assert.deepEqual(record.earlyPasses, [true]);
  assert.equal(result.reply, "Soccer practice is at five thirty today.");
  assert.equal(result.firstPart, "Soccer practice is at five thirty today.");
});

await check("an action before say: nothing early (actions report after they finish)", async () => {
  const { result, record } = await run({ rounds: [[tool("start_timer", { seconds: 600, label: "pasta" }), sayBlock("Pasta timer set for ten minutes. Enjoy dinner tonight.", "household")]] }, { heard: "set a pasta timer for 10 minutes" });
  assert.deepEqual(record.early, []);
  assert.deepEqual(record.ran, ["timer.start"]);
  assert.equal(result.firstPart ?? null, null);
});

await check("a tool after an early say never runs, and there's no second round", async () => {
  const { result, record } = await run({ rounds: [[sayBlock(TWO), tool("start_timer", { seconds: 600, label: null })], [sayBlock("Never asked for.")]] }, { heard: "when is soccer, and set a timer for ten minutes" });
  assert.deepEqual(record.early, ["Soccer practice is at five thirty today."]);
  assert.deepEqual(record.ran, [], "the timer after say didn't run");
  assert.equal(result.rounds, 1);
  assert.equal(result.reply, TWO);
});

await check("done and not_for_me never start early; unclear only outside a follow-up", async () => {
  assert.deepEqual((await run({ rounds: [[sayBlock("All of that is done for you now. Anything else?", "done")]] })).record.early, []);
  assert.deepEqual((await run({ rounds: [[sayBlock("", "not_for_me")]] })).record.early, []);
  assert.deepEqual((await run({ rounds: [[sayBlock("Sorry, I didn't quite get that one. Could you say it again?", "unclear")]] })).record.early, ["Sorry, I didn't quite get that one."]);
  assert.deepEqual((await run({ rounds: [[sayBlock("Sorry, I didn't quite get that one. Could you say it again?", "unclear")]] }, { followUp: true })).record.early, []);
});

await check("say written in another order: nothing early, the whole answer as usual", async () => {
  const { result, record } = await run({ rounds: [[sayBlock(TWO)]], rawSay: JSON.stringify({ reply: TWO, kind: "household", expects_reply: false }) });
  assert.deepEqual(record.early, []);
  assert.equal(result.reply, TWO);
});

await check("the stream breaks after the part went out: the part is the answer", async () => {
  const { result, record } = await run({ rounds: [{ failAfter: 26, blocks: [sayBlock(TWO)] }] });
  assert.deepEqual(record.early, ["Soccer practice is at five thirty today."]);
  assert.equal(result.reply, "Soccer practice is at five thirty today.");
});

await check("the stream breaks before any part: the request fails as before", async () => {
  await assert.rejects(run({ rounds: [{ failAfter: 3, blocks: [sayBlock(TWO)] }] }));
});

if (failures > 0) {
  console.error(`${failures} early speech check(s) failed`);
  process.exit(1);
}
console.log("voice early speech tests passed");
