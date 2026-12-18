// Speaking an answer's first sentence while Claude is still writing the rest
// (lib/voiceAi.ts onEarly, lib/voiceBrain.ts streaming). What must hold:
// only answers with nothing done start early; the part is moderated before
// anything of it can be heard; the rest is moderated with the whole, and if
// it fails nothing more is said; partial text never acts; the say tool's
// streamed input is read strictly; and a part whose check hasn't passed yet
// is withdrawn when the round is refused, cut short or broken, or asks for
// more than say (the request then goes on as if nothing had started early).

import assert from "node:assert/strict";
import { AI_UNAVAILABLE_REPLY, UNSUITABLE_REPLY, VOICE_AI_TOOLS, earlyPart, restAfter, runVoiceAi, speaksEarly, type VoiceAiClient, type VoiceAiContext } from "../src/lib/voiceAi";
import { VOICE_CLAUDE_MAX_TOKENS, claudeBrain, claudeStreamFrom, claudeThinkingFrom, parseSayPrefix, stoppedNormally, type ClaudeStream, type MessagesClient } from "../src/lib/voiceBrain";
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
  /** One entry per round: the blocks the model writes (optionally breaking after N pieces, or stopping another way). */
  rounds: Array<Block[] | { failAfter?: number; stop?: string; blocks: Block[] }>;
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

async function run(script: Script, options: {
  flag?: (text: string) => boolean; moderationDown?: boolean; followUp?: boolean; heard?: string;
  /** Holds the first moderation call (the part's check) until the request has finished. */
  holdPartCheck?: boolean;
  /** ...or until this tool's call starts streaming, letting the check pass before the round ends. */
  releaseCheckAt?: string;
  context?: Partial<VoiceAiContext>;
} = {}) {
  let round = 0;
  let ended = false;
  const record: Run = { early: [], earlyPasses: [], moderated: [], drafts: [], ran: [], earlyBeforeEnd: [] };
  let releaseCheck = () => { /* set below */ };
  // (Or after half a second, so code that waited on it fails an assertion instead of hanging.)
  const held = new Promise<void>(resolve => {
    const timer = setTimeout(resolve, 500);
    releaseCheck = () => { clearTimeout(timer); resolve(); };
  });
  const messages: MessagesClient = {
    messages: {
      async create() { throw new Error("streaming only"); },
      stream(): ClaudeStream {
        const step = script.rounds[round++];
        const blocks = Array.isArray(step) ? step : step.blocks;
        const failAfter = Array.isArray(step) ? Infinity : step.failAfter ?? Infinity;
        const stop = Array.isArray(step) ? "tool_use" : step.stop ?? "tool_use";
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
                if (block.name === options.releaseCheckAt) {
                  releaseCheck();
                  for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
                }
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
          finalMessage: async () => ({ content: content as never, stop_reason: stop as never, usage: { input_tokens: 10, output_tokens: 5 } }),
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
        if (options.holdPartCheck && record.moderated.length === 1) await held;
        if (options.moderationDown) throw new Error("down");
        return { results: body.input.map(text => ({ flagged: options.flag?.(text) ?? false })) };
      },
    },
  };
  const brain = claudeBrain(messages, { model: "claude-haiku-5-5", tools: VOICE_AI_TOOLS, maxOutputTokens: VOICE_CLAUDE_MAX_TOKENS, timeoutMs: 6000, stream: true });
  const heard = options.heard ?? "when is soccer";
  let result: Awaited<ReturnType<typeof runVoiceAi>>;
  try {
    result = await runVoiceAi(client, heard, { ...context, followUp: options.followUp, ...options.context }, [], async action => {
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
      readHousehold: async () => "Grocery list: milk, eggs.",
      lookUpOnline: async () => ({ kind: "answer", answer: "Target closes at ten tonight." }),
    });
  } finally {
    // A held check answers (passing) only now, after the request is over.
    releaseCheck();
    for (let i = 0; i < 3; i++) await new Promise(resolve => setImmediate(resolve));
  }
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

// ---------------------------------------------------------------------------
// Withdrawing a part whose check hasn't passed yet (it passes, but too late)

const PART = "Soccer practice is at five thirty today.";

await check("a refusal before the part's check passed: never heard, the fixed refusal is said", async () => {
  const { result, record } = await run({ rounds: [{ stop: "refusal", blocks: [sayBlock(TWO)] }] }, { holdPartCheck: true });
  assert.deepEqual(record.early, [PART]);
  assert.deepEqual(record.earlyPasses, [false], "the check passed only after the refusal: withdrawn");
  assert.equal(result.reply, UNSUITABLE_REPLY);
  assert.equal(result.type, "refused");
  assert.equal(result.firstPart, undefined);
});

await check("a refusal after the part went out: the part is the answer, nothing more", async () => {
  const { result, record } = await run({ rounds: [{ stop: "refusal", blocks: [sayBlock(TWO)] }] });
  assert.deepEqual(record.earlyPasses, [true]);
  assert.equal(result.reply, PART);
  assert.equal(result.firstPart, PART);
});

await check("cut off at max_tokens before the check passed: withdrawn, answered as without early", async () => {
  const { result, record } = await run({ rounds: [{ stop: "max_tokens", blocks: [sayBlock(TWO)] }] }, { holdPartCheck: true });
  assert.deepEqual(record.earlyPasses, [false]);
  assert.equal(result.type, "not_understood");
  assert.equal(result.firstPart, undefined);
  for (const stop of ["pause_turn", "model_context_window_exceeded", "something_new"]) {
    const other = await run({ rounds: [{ stop, blocks: [sayBlock(TWO)] }] }, { holdPartCheck: true });
    assert.deepEqual(other.record.earlyPasses, [false], stop);
  }
});

await check("cut off after the part went out: the part is the answer", async () => {
  const { result, record } = await run({ rounds: [{ stop: "max_tokens", blocks: [sayBlock(TWO)] }] });
  assert.deepEqual(record.earlyPasses, [true]);
  assert.equal(result.reply, PART);
});

await check("the stream breaks before the part's check passed: withdrawn, the request fails as before", async () => {
  const early: boolean[] = [];
  await assert.rejects(run({ rounds: [{ failAfter: 26, blocks: [sayBlock(TWO)] }] }, { holdPartCheck: true }).catch(err => {
    early.push(true);
    throw err;
  }));
  assert.deepEqual(early, [true]);
});

await check("say then a read, before the part's check passed: withdrawn, the read runs and the next round answers", async () => {
  const after = "The grocery list has milk and eggs on it. That's everything.";
  const { result, record } = await run({ rounds: [[sayBlock(TWO), tool("household_info", { topic: "grocery_list", name: null })], [sayBlock(after)]] }, { holdPartCheck: true });
  assert.deepEqual(record.early, [PART], "nothing else starts early once one was withdrawn");
  assert.deepEqual(record.earlyPasses, [false]);
  assert.equal(result.reads, 1);
  assert.equal(result.rounds, 2);
  assert.equal(result.reply, after);
  assert.equal(result.firstPart, undefined);
});

await check("withdrawn the moment another tool starts, even if the check then passes before the round ends", async () => {
  const after = "The grocery list has milk and eggs on it. That's everything.";
  const { result, record } = await run({ rounds: [[sayBlock(TWO), tool("household_info", { topic: "grocery_list", name: null })], [sayBlock(after)]] }, { holdPartCheck: true, releaseCheckAt: "household_info" });
  assert.deepEqual(record.earlyPasses, [false]);
  assert.equal(result.reads, 1);
  assert.equal(result.reply, after);
});

await check("say then a lookup, before the part's check passed: withdrawn, the lookup answers", async () => {
  const { result, record } = await run({ rounds: [[sayBlock("I think it closes at nine tonight. Let me check that.", "general"), tool("look_up_online", { question: "when does Target close tonight" })]] }, {
    holdPartCheck: true, heard: "when does Target close tonight", context: { webLookups: true },
  });
  assert.deepEqual(record.earlyPasses, [false]);
  assert.equal(result.web, true);
  assert.equal(result.reply, "Target closes at ten tonight.");
});

await check("say then an action, before the part's check passed: withdrawn, handled as without early", async () => {
  const { result, record } = await run({ rounds: [[sayBlock(TWO), tool("start_timer", { seconds: 600, label: null })]] }, { holdPartCheck: true, heard: "when is soccer, and set a timer for ten minutes" });
  assert.deepEqual(record.earlyPasses, [false]);
  assert.deepEqual(record.ran, ["timer.start"]);
  assert.equal(result.firstPart, undefined);
});

await check("say then a grocery ask, before the part's check passed: withdrawn, the ask runs as without early", async () => {
  const { result, record } = await run({ rounds: [[sayBlock(TWO), tool("ask_for_grocery", { item: "skinny popcorn", asker: null })]] }, { holdPartCheck: true, heard: "when is soccer, and add skinny popcorn to the list" });
  assert.deepEqual(record.earlyPasses, [false]);
  assert.deepEqual(record.ran, ["grocery.ask"]);
  assert.equal(result.firstPart, undefined);
});

await check("a grocery ask after an early say never runs", async () => {
  const { result, record } = await run({ rounds: [[sayBlock(TWO), tool("ask_for_grocery", { item: "skinny popcorn", asker: null })]] }, { heard: "when is soccer, and add skinny popcorn to the list" });
  assert.deepEqual(record.early, ["Soccer practice is at five thirty today."]);
  assert.deepEqual(record.ran, [], "the ask after say didn't run");
  assert.equal(result.reply, TWO);
});

await check("a refused action call counts as tried: nothing starts early after it", async () => {
  // No "timer" in what was said, so the timer call is refused; the next round's answer isn't early.
  const { result, record } = await run({ rounds: [[tool("start_timer", { seconds: 600, label: null })], [sayBlock(TWO)]] });
  assert.deepEqual(record.ran, []);
  assert.deepEqual(record.early, []);
  assert.equal(result.reply, TWO);
});

await check("the brain says when another tool starts after say, and which stops are normal", async () => {
  const seen: string[] = [];
  const blocks = [sayBlock(TWO), tool("household_info", { topic: "grocery_list", name: null })];
  const content = blocks.map((block, i) => ({ ...block, id: `toolu_${i}` }));
  const messages: MessagesClient = {
    messages: {
      async create() { throw new Error("streaming only"); },
      stream(): ClaudeStream {
        return {
          async *[Symbol.asyncIterator]() {
            for (const [index, block] of content.entries()) {
              seen.push(`start ${(block as { name: string }).name}`);
              yield { type: "content_block_start", index, content_block: { ...block, input: {} } } as never;
              const json = JSON.stringify((block as { input: unknown }).input);
              yield { type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json: json } } as never;
              yield { type: "content_block_stop", index } as never;
            }
          },
          finalMessage: async () => ({ content: content as never, stop_reason: "tool_use" as never }),
          abort() { /* nothing to stop */ },
        };
      },
    },
  };
  const brain = claudeBrain(messages, { model: "claude-haiku-5-5", tools: VOICE_AI_TOOLS, maxOutputTokens: VOICE_CLAUDE_MAX_TOKENS, timeoutMs: 6000, stream: true });
  const step = await brain.start("rules", [{ role: "user", content: "hi" }]).next({ say: say => seen.push(`say ${say.complete}`), otherTool: () => seen.push("other tool") });
  assert.deepEqual(seen, ["start say", "say true", "start household_info", "other tool"]);
  assert.equal(step.stop, "tool_use");
  assert.equal(stoppedNormally(step), true);
  assert.equal(stoppedNormally({ refused: true, stop: "refusal" }), false);
  assert.equal(stoppedNormally({ refused: false, stop: "max_tokens" }), false);
  assert.equal(stoppedNormally({ refused: false, stop: "end_turn" }), true);
  assert.equal(stoppedNormally({ refused: false }), true, "OpenAI's brain gives no stop");
});

if (failures > 0) {
  console.error(`${failures} early speech check(s) failed`);
  process.exit(1);
}
console.log("voice early speech tests passed");
