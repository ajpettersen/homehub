// Which model is the wall screen's voice "brain" (the AI step in
// lib/voiceAi.ts), chosen by the VOICE_BRAIN env var:
//
// - "openai" (default): OpenAI's Responses API, VOICE_AI_MODEL.
// - "claude": Anthropic's Messages API through the official SDK
//   (VOICE_CLAUDE_MODEL, claude-haiku-5-5 unless set to claude-sonnet-5-5).
//   Needs ANTHROPIC_API_KEY; without one it falls back to "openai".
//
// A brain only runs model rounds. Everything around it is shared and stays
// in voiceAi.ts: the same VOICE_AI_TOOLS (each call still becomes a
// VoiceAction through aiCallToAction and the cue-word checks), household
// data as quoted user content, the read limit, the answer-only rule after an
// online lookup, say's kind and expects_reply, OpenAI moderation of
// everything said or saved, caps, no retries on paid calls, no transcripts
// in logs. test/voice-brain-parity.test.ts runs the same scripted cases
// through both brains and compares what they did.
//
// Claude's speed settings (env, read once at start):
// - VOICE_CLAUDE_STREAM (on unless "off"): rounds are streamed, and only the
//   say tool streams its input as it's written (eager_input_streaming), so
//   voiceAi.ts can start speaking an answer's first sentence. A
//   look_up_online call that starts as the round's first tool call is
//   reported the moment it starts, so the screen can say "Let me look that
//   up." before the round ends. Every tool's input is parsed strictly from
//   what arrived, never the SDK's tolerant guess, and nothing acts (and no
//   search starts) before the round has ended normally.
// - VOICE_CLAUDE_THINKING ("adaptive", the default, or "off"): "off" sends
//   thinking disabled at effort low (Haiku 5.5 only; Sonnet 5.5 refuses it).
//   Anthropic warns thinking off can make a model skip a tool call, so it
//   stays opt-in until test:voice-brain-live shows it does the same.
// - The tools + system prompt (the same bytes for every household) are
//   cached for an hour, since the family's requests are often 5–60 minutes
//   apart; the conversation, which starts with the time, for 5 minutes (a
//   second round reads it). prewarm() writes the tools + system prompt when
//   nothing has used them for most of an hour (POST /kiosk/voice/warm, as
//   someone starts talking).
//
// Claude-only differences, all on the side of doing less: plain words
// (no say call) get the strictest kind that fits (voiceAi.ts), a refusal or
// any stop but a normal one never acts, and there is no refusal fallback
// (Haiku 5.5 has none; a declined request gets the screen's fixed
// "ask a grown-up" reply, which is what a kids' screen should say).
import Anthropic from "@anthropic-ai/sdk";
import { reportAnthropicUsage } from "./aiUsageReport";

/** One tool call from a round, with its arguments parsed (null if they weren't valid JSON). */
export interface BrainCall {
  id: string;
  name: string;
  args: unknown;
}

/** Tokens one round used (Claude only), for the log: numbers only. */
export interface BrainUsage {
  input: number;
  cacheRead: number;
  cacheWrite: number;
  /** The part of cacheWrite kept for an hour (the tools + system prompt). */
  cacheWrite1h: number;
  output: number;
}

export interface BrainStep {
  calls: BrainCall[];
  /** Plain words instead of a tool call (Claude, whose tool use can't be forced on newer models). */
  text: string | null;
  /** The model's own safety refusal. */
  refused: boolean;
  /**
   * Why the round stopped (Claude's stop_reason; absent from OpenAI's brain,
   * whose rounds aren't streamed). Anything but tool_use, end_turn or
   * stop_sequence is a cut-short round: see stoppedNormally.
   */
  stop?: string;
  usage?: BrainUsage;
}

export interface BrainTurn {
  role: "user" | "assistant";
  content: string;
}

/** What a streaming round reports while it's written. Nothing it reports ever acts. */
export interface BrainWatch {
  /** The say tool's reply so far, only when say is the round's first tool call. */
  say(sofar: SaySoFar): void;
  /** Another tool call started after say: say may not be the round's whole answer. */
  otherTool(): void;
  /**
   * A look_up_online call started as the round's first tool call (its input
   * not yet arrived). Only a signal: the call itself still counts only once
   * the round has ended normally, with its input parsed strictly.
   */
  lookup?(): void;
}

/** One request's conversation with the model. */
export interface BrainSession {
  /**
   * One model round. Throws if the call fails (never retried). A streaming
   * brain tells `watch` the say tool's reply as it's written, but only when
   * say is the round's first tool call, and when a look_up_online call
   * starts as the first tool call; what it reports never acts.
   */
  next(watch?: BrainWatch): Promise<BrainStep>;
  /** The results of the last round's calls, in the same order. */
  answer(results: Array<{ id: string; output: string }>): void;
}

export interface VoiceBrain {
  name: "openai" | "claude";
  model: string;
  /** How it runs (thinking, streaming), for the log. */
  mode?: string;
  start(system: string, turns: BrainTurn[]): BrainSession;
  /**
   * Gets the model's cached prompt ready ahead of a request, when it has
   * likely gone cold. Null when nothing was sent. Never retried.
   */
  prewarm?(system: string): Promise<BrainUsage | null>;
}

/** An OpenAI-style function tool, as VOICE_AI_TOOLS writes them. */
export interface FunctionTool {
  type: "function";
  name: string;
  description: string;
  strict: boolean;
  parameters: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// OpenAI (Responses API)

interface OutputItem {
  type?: string;
  name?: string;
  arguments?: string;
  call_id?: string;
  [key: string]: unknown;
}

export interface ResponsesClient {
  responses: {
    create(body: Record<string, unknown>, options: { timeout: number; maxRetries: number }): Promise<{ output?: OutputItem[] | null }>;
  };
}

export function openAiBrain(client: ResponsesClient, settings: { model: string; reasoning: string; tools: FunctionTool[]; maxOutputTokens: number; timeoutMs: number }): VoiceBrain {
  return {
    name: "openai",
    model: settings.model,
    mode: `reasoning-${settings.reasoning}`,
    start(system, turns) {
      const input: unknown[] = turns.map(turn => ({ role: turn.role, content: turn.content }));
      return {
        async next() {
          const response = await client.responses.create({
            model: settings.model,
            instructions: system,
            input,
            tools: settings.tools,
            tool_choice: "required",
            parallel_tool_calls: true,
            reasoning: { effort: settings.reasoning },
            max_output_tokens: settings.maxOutputTokens,
            // Don't keep transcripts on OpenAI's side. Reasoning is passed back
            // between rounds in encrypted form instead.
            store: false,
            include: ["reasoning.encrypted_content"],
          }, { timeout: settings.timeoutMs, maxRetries: 0 });
          const output = response.output ?? [];
          input.push(...output);
          const calls = output
            .filter(item => item?.type === "function_call" && typeof item.name === "string")
            .map(item => {
              let args: unknown = null;
              try {
                args = JSON.parse(typeof item.arguments === "string" ? item.arguments : "null");
              } catch { /* stays null */ }
              return { id: String(item.call_id ?? ""), name: item.name!, args };
            });
          return { calls, text: null, refused: false };
        },
        answer(results) {
          for (const result of results) input.push({ type: "function_call_output", call_id: result.id, output: result.output });
        },
      };
    },
  };
}

// ---------------------------------------------------------------------------
// Claude (Messages API)

export const CLAUDE_BRAIN_MODELS = ["claude-haiku-5-5", "claude-sonnet-5-5"] as const;
export type ClaudeBrainModel = (typeof CLAUDE_BRAIN_MODELS)[number];

/**
 * VOICE_CLAUDE_THINKING: "adaptive" (the default, no `thinking` field: the
 * model thinks when it decides to, at effort "low") or "off"
 * (`thinking: {type: "disabled"}`, accepted on Haiku 5.5 at effort high or
 * below; Sonnet 5.5 refuses it, so "off" is ignored there). Off skips the
 * thinking tokens a round may write before its first word, which is most of
 * a slow round; Anthropic's warning is that a model with thinking off can
 * skip a tool call it needs, so test:voice-brain-live checks both on the real
 * API before it's switched (see CLAUDE.md, Voice).
 */
export type ClaudeThinking = "adaptive" | "off";
export function claudeThinkingFrom(env: Record<string, string | undefined>, model: ClaudeBrainModel): ClaudeThinking {
  const wanted = (env.VOICE_CLAUDE_THINKING ?? "").trim().toLowerCase();
  return (wanted === "off" || wanted === "disabled") && model === "claude-haiku-5-5" ? "off" : "adaptive";
}

/** VOICE_CLAUDE_STREAM=off goes back to whole responses (no early first sentence). On by default. */
export function claudeStreamFrom(env: Record<string, string | undefined>): boolean {
  const wanted = (env.VOICE_CLAUDE_STREAM ?? "").trim().toLowerCase();
  return !(wanted === "off" || wanted === "0" || wanted === "false");
}

/**
 * Strict tool schemas take a smaller JSON Schema subset than OpenAI's:
 * `type: ["string", "null"]` becomes an anyOf. Everything else in
 * VOICE_AI_TOOLS (objects with additionalProperties false, enums, plain
 * types) carries over as is.
 */
export function claudeSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(claudeSchema);
  if (!schema || typeof schema !== "object") return schema;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema as Record<string, unknown>)) out[key] = claudeSchema(value);
  if (Array.isArray(out.type)) {
    const types = out.type as string[];
    delete out.type;
    const { description, ...rest } = out;
    const branches = types.map(type => (type === "null" ? { type: "null" } : { ...rest, type }));
    return { ...(description !== undefined ? { description } : {}), anyOf: branches };
  }
  return out;
}

/**
 * The tools + system prompt's cache marker: an hour, not the default 5
 * minutes. Writing it costs 2x input instead of 1.25x (about $0.001 for the
 * ~5.5k tokens on Haiku 5.5), but every read within the hour refreshes it, so
 * a family asking every 20 minutes pays one write instead of one per request.
 * It must come before the conversation's 5-minute marker (longer first).
 */
export const PREFIX_CACHE = { type: "ephemeral" as const, ttl: "1h" as const };

/**
 * The tools as Claude takes them. With `streamSay`, only the say tool streams
 * its input as it's written (eager_input_streaming), so its reply can start
 * being spoken at the first sentence. Every other tool keeps the API's
 * default: each argument arrives whole and checked. Say's finished input is
 * parsed strictly here and checked again in voiceAi.ts, never trusted as the
 * SDK's tolerant parse leaves it.
 */
export function claudeTools(tools: FunctionTool[], streamSay = false): Anthropic.Messages.Tool[] {
  return tools.map((tool, index) => ({
    name: tool.name,
    description: tool.description,
    input_schema: claudeSchema(tool.parameters) as Anthropic.Messages.Tool.InputSchema,
    strict: true,
    ...(streamSay && tool.name === "say" ? { eager_input_streaming: true } : {}),
    // The tools and the system prompt never change, so they're cached together (the last tool marks the end).
    ...(index === tools.length - 1 ? { cache_control: PREFIX_CACHE } : {}),
  }));
}

/** Consecutive turns from the same side go in one message, as separate text blocks. */
export function claudeMessages(turns: BrainTurn[]): Anthropic.Messages.MessageParam[] {
  const messages: Anthropic.Messages.MessageParam[] = [];
  for (const turn of turns) {
    const last = messages[messages.length - 1];
    if (last && last.role === turn.role && Array.isArray(last.content)) {
      (last.content as Anthropic.Messages.TextBlockParam[]).push({ type: "text", text: turn.content });
    } else {
      messages.push({ role: turn.role, content: [{ type: "text", text: turn.content }] });
    }
  }
  return messages;
}

type ClaudeMessage = Pick<Anthropic.Messages.Message, "content" | "stop_reason"> & { usage?: Partial<Anthropic.Messages.Usage> | null };
type RequestOptions = { timeout: number; maxRetries: number };

/** What a streamed request gives back: its events as they come, then the whole message. */
export interface ClaudeStream extends AsyncIterable<Anthropic.Messages.RawMessageStreamEvent> {
  finalMessage(): Promise<ClaudeMessage>;
  abort(): void;
}

/** The part of the Anthropic SDK this uses (a fake stands in for it in tests). */
export interface MessagesClient {
  messages: {
    create(body: Anthropic.Messages.MessageCreateParamsNonStreaming, options: RequestOptions): Promise<ClaudeMessage>;
    stream?(body: Omit<Anthropic.Messages.MessageCreateParamsNonStreaming, "stream">, options: RequestOptions): ClaudeStream;
  };
}

/**
 * Claude's output cap. Thinking counts toward it (Haiku 5.5 may think a little
 * even at effort "low"), and a round cut off at the cap never acts, so it's
 * roomier than OpenAI's. Only what is actually written is billed or waited for.
 */
export const VOICE_CLAUDE_MAX_TOKENS = 2_000;

/**
 * Added to the shared system prompt for Claude only. Tool use can't be forced
 * on these models, and plain words lose the say tool's kind and
 * expects_reply, so the prompt asks for say every time.
 */
export const CLAUDE_SAY_RULE = "Always answer by calling the say tool, never in plain text, so the screen knows the kind of reply and whether you expect an answer.";

/**
 * The stop reasons whose tool calls may run. Anything else (refusal,
 * max_tokens, pause_turn, a reason added later) never acts.
 */
const ACTING_STOPS = new Set(["tool_use", "end_turn", "stop_sequence"]);

/** The round ended the ordinary way: not refused, not cut off (max_tokens, pause_turn, anything new). */
export function stoppedNormally(step: Pick<BrainStep, "refused" | "stop">): boolean {
  return !step.refused && (step.stop === undefined || ACTING_STOPS.has(step.stop));
}

/** The say tool's input so far, as it streams: its kind, then its reply, in that order or not at all. */
export interface SaySoFar {
  kind: string;
  /** The reply's words so far (decoded), only up to the last whole character. */
  reply: string;
  /** The reply's closing quote has arrived: no more words will follow. */
  complete: boolean;
}

const SAY_START = /^\s*\{\s*"kind"\s*:\s*"([a-z_]{1,24})"\s*,\s*"reply"\s*:\s*"/;

/**
 * Reads the say tool's partial JSON as it streams, strictly: only
 * `{"kind": "...", "reply": "...` in that order (VOICE_AI_TOOLS lists kind
 * first). Anything else, an unfinished escape aside, gives null, and nothing
 * is spoken early.
 */
export function parseSayPrefix(json: string): SaySoFar | null {
  const start = SAY_START.exec(json);
  if (!start) return null;
  let raw = "";
  let complete = false;
  for (let i = start[0].length; i < json.length; i++) {
    const ch = json[i];
    if (ch === "\\") {
      const width = json[i + 1] === "u" ? 6 : 2;
      // An escape that hasn't fully arrived: stop before it.
      if (i + width > json.length) break;
      raw += json.slice(i, i + width);
      i += width - 1;
      continue;
    }
    if (ch === "\"") {
      complete = true;
      break;
    }
    raw += ch;
  }
  try {
    return { kind: start[1], reply: JSON.parse(`"${raw}"`) as string, complete };
  } catch {
    return null;
  }
}

/** Strict JSON for a tool's input (never the SDK's tolerant guess); null if it isn't valid. */
function strictInput(json: string, fallback: unknown): unknown {
  if (json === "") return fallback ?? null;
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
}

function usageOf(message: ClaudeMessage): BrainUsage | undefined {
  const usage = message.usage;
  if (!usage) return undefined;
  return {
    input: usage.input_tokens ?? 0,
    cacheRead: usage.cache_read_input_tokens ?? 0,
    cacheWrite: usage.cache_creation_input_tokens ?? 0,
    cacheWrite1h: usage.cache_creation?.ephemeral_1h_input_tokens ?? 0,
    output: usage.output_tokens ?? 0,
  };
}

/** How long the cached tools + system prompt are likely still there (an hour from their last use). */
export const PREFIX_WARM_MS = 55 * 60_000;
/** After a pre-warm that failed, the next one may go this much later. */
const PREWARM_AFTER_FAILURE_MS = 5 * 60_000;
/** Pre-warms a day, for the whole server (an hour apart, it needs at most 24). */
export const PREWARM_DAILY_MAX = 30;
/**
 * Nobody waits on a pre-warm, and writing a cold prefix has taken over 5 s,
 * so it gets longer than a round before it counts as failed.
 */
const PREWARM_TIMEOUT_MS = 15_000;

export function claudeBrain(client: MessagesClient, settings: {
  model: ClaudeBrainModel; tools: FunctionTool[]; maxOutputTokens: number; timeoutMs: number;
  thinking?: ClaudeThinking; stream?: boolean;
}): VoiceBrain {
  const thinking = settings.thinking ?? "adaptive";
  const streaming = settings.stream === true && typeof client.messages.stream === "function";
  const tools = claudeTools(settings.tools, streaming);
  // The same bytes every request, so tools + system stay one cached prefix.
  const cachedSystem = (system: string): Anthropic.Messages.TextBlockParam[] => [{ type: "text", text: `${system}\n${CLAUDE_SAY_RULE}`, cache_control: PREFIX_CACHE }];
  // The settings that are part of the cached prefix: a pre-warm must send exactly these.
  const fixed = {
    model: settings.model,
    tools,
    // Forcing a tool call isn't allowed on Sonnet 5.5 (and skips thinking on
    // Haiku 5.5); the prompt asks for say, and strict keeps arguments to the schema.
    tool_choice: { type: "auto" as const },
    // Adaptive (no `thinking` field): effort "low" (Haiku 5.5's default is
    // "medium") makes it think little or not at all on simple requests.
    // "off" turns thinking off (VOICE_CLAUDE_THINKING); effort stays low.
    ...(thinking === "off" ? { thinking: { type: "disabled" as const } } : {}),
    output_config: { effort: "low" as const },
  };
  /** When this brain last sent anything, for pre-warming only a cold cache. */
  let lastSent = 0;
  let prewarming = false;
  let prewarmDay = "";
  let prewarmsToday = 0;
  return {
    name: "claude",
    model: settings.model,
    mode: `${thinking === "off" ? "thinking-off" : "adaptive"}${streaming ? "+stream" : ""}`,
    start(system, turns) {
      const messages = claudeMessages(turns);
      const systemBlocks = cachedSystem(system);
      const body = (): Omit<Anthropic.Messages.MessageCreateParamsNonStreaming, "stream"> => ({
        ...fixed,
        max_tokens: settings.maxOutputTokens,
        system: systemBlocks,
        // The conversation so far is cached too, so a second round (after a
        // read or a failed action) reads the household data instead of
        // sending it again. 5 minutes: it starts with the time, so it's never
        // the same for long. One more of the four cache breakpoints (3 used).
        cache_control: { type: "ephemeral" },
        messages,
      });
      /** One round, streamed: tells `watch` the say tool's reply as it's written. */
      const streamRound = async (watch?: BrainWatch) => {
        const stream = client.messages.stream!(body(), { timeout: settings.timeoutMs, maxRetries: 0 });
        // The SDK's timeout ends at the first byte; this one covers the whole round.
        const deadline = setTimeout(() => stream.abort(), settings.timeoutMs);
        const json = new Map<number, string>();
        let sayIndex: number | null = null;
        let firstTool = true;
        try {
          for await (const event of stream) {
            if (event.type === "content_block_start" && event.content_block.type === "tool_use") {
              json.set(event.index, "");
              // Only a say that comes before any other tool call is spoken early.
              if (firstTool && event.content_block.name === "say") sayIndex = event.index;
              // A lookup as the first tool call: the screen can say the filler now.
              else if (firstTool && event.content_block.name === "look_up_online") {
                try {
                  watch?.lookup?.();
                } catch { /* the round goes on */ }
              }
              // Anything after that say: what it said may not be the whole answer.
              else if (watch && sayIndex !== null) {
                try {
                  watch.otherTool();
                } catch { /* the round goes on */ }
              }
              firstTool = false;
            } else if (event.type === "content_block_delta" && event.delta.type === "input_json_delta" && json.has(event.index)) {
              const sofar = json.get(event.index)! + event.delta.partial_json;
              json.set(event.index, sofar);
              if (watch && event.index === sayIndex) {
                const said = parseSayPrefix(sofar);
                if (said) {
                  try {
                    watch.say(said);
                  } catch { /* the round goes on */ }
                }
              }
            }
          }
          return { message: await stream.finalMessage(), json };
        } finally {
          clearTimeout(deadline);
        }
      };
      return {
        async next(watch) {
          lastSent = Date.now();
          let message: ClaudeMessage;
          let json = new Map<number, string>();
          if (streaming) ({ message, json } = await streamRound(watch));
          else message = await client.messages.create({ ...body(), stream: false }, { timeout: settings.timeoutMs, maxRetries: 0 });
          // What it used, for the AI usage card: numbers only (lib/aiUsage.ts).
          reportAnthropicUsage((message as { model?: string }).model ?? settings.model, message.usage);
          const usage = usageOf(message);
          const stop = String(message.stop_reason);
          // A refusal can cut a tool call off part-way: never run that turn's tools.
          if (stop === "refusal") return { calls: [], text: null, refused: true, stop, usage };
          // Passed back whole (thinking blocks included, unchanged) so the next round's history stays append-only.
          messages.push({ role: "assistant", content: message.content as Anthropic.Messages.ContentBlockParam[] });
          // A tool call cut off at max_tokens may parse as a partial object: don't run it. Same for any other stop.
          if (!ACTING_STOPS.has(stop)) return { calls: [], text: null, refused: false, stop, usage };
          const calls = message.content
            .map((block, index) => ({ block, index }))
            .filter((item): item is { block: Anthropic.Messages.ToolUseBlock; index: number } => item.block.type === "tool_use")
            // Streamed input is parsed strictly from what arrived, not taken from the SDK's tolerant parse.
            .map(({ block, index }) => ({ id: block.id, name: block.name, args: json.has(index) ? strictInput(json.get(index)!, block.input) : (block.input ?? null) }));
          const text = message.content
            .filter((block): block is Anthropic.Messages.TextBlock => block.type === "text")
            .map(block => block.text)
            .join(" ")
            .trim();
          return { calls, text: text || null, refused: false, stop, usage };
        },
        answer(results) {
          messages.push({
            role: "user",
            content: results.map(result => ({ type: "tool_result" as const, tool_use_id: result.id, content: result.output })),
          });
        },
      };
    },
    async prewarm(system) {
      // Someone started talking: if nothing has used the cached tools + system
      // for most of an hour, write them now (a max_tokens 0 request: reads the
      // prompt, answers nothing), so the real request reads them. One at a
      // time for the whole server (the prefix is every household's), at most
      // PREWARM_DAILY_MAX a day, never retried.
      const now = Date.now();
      const day = new Date(now).toISOString().slice(0, 10);
      if (day !== prewarmDay) { prewarmDay = day; prewarmsToday = 0; }
      if (prewarming || now - lastSent < PREFIX_WARM_MS || prewarmsToday >= PREWARM_DAILY_MAX) return null;
      prewarming = true;
      prewarmsToday += 1;
      lastSent = now;
      try {
        const message = await client.messages.create({
          ...fixed,
          max_tokens: 0,
          system: cachedSystem(system),
          messages: [{ role: "user", content: "(warming up)" }],
          stream: false,
        }, { timeout: Math.max(settings.timeoutMs, PREWARM_TIMEOUT_MS), maxRetries: 0 });
        reportAnthropicUsage((message as { model?: string }).model ?? settings.model, message.usage);
        return usageOf(message) ?? null;
      } catch (err) {
        // Nothing was likely written: the next start of talking may try again a little later.
        if (lastSent === now) lastSent = now - PREFIX_WARM_MS + PREWARM_AFTER_FAILURE_MS;
        throw err;
      } finally {
        prewarming = false;
      }
    },
  };
}

// ---------------------------------------------------------------------------
// Choosing

export type BrainChoice = { name: "openai" } | { name: "claude"; model: ClaudeBrainModel; reason?: undefined } | { name: "openai"; reason: "no_anthropic_key" | "unknown_brain" | "unknown_model" };

/** What VOICE_BRAIN (and VOICE_CLAUDE_MODEL, ANTHROPIC_API_KEY) ask for, falling back to OpenAI. */
export function chooseBrain(env: Record<string, string | undefined>): BrainChoice {
  const wanted = (env.VOICE_BRAIN ?? "openai").trim().toLowerCase();
  if (wanted === "" || wanted === "openai") return { name: "openai" };
  if (wanted !== "claude") return { name: "openai", reason: "unknown_brain" };
  if (!env.ANTHROPIC_API_KEY) return { name: "openai", reason: "no_anthropic_key" };
  const model = (env.VOICE_CLAUDE_MODEL ?? "claude-haiku-5-5").trim();
  if (!(CLAUDE_BRAIN_MODELS as readonly string[]).includes(model)) return { name: "openai", reason: "unknown_model" };
  return { name: "claude", model: model as ClaudeBrainModel };
}

let anthropic: Anthropic | null = null;
/** The real Anthropic client, made on first use. ANTHROPIC_BASE_URL (a local fake) is ignored in production. */
export function anthropicClient(): MessagesClient {
  anthropic ??= new Anthropic({
    apiKey: process.env.ANTHROPIC_API_KEY,
    baseURL: process.env.NODE_ENV === "production" ? "https://api.anthropic.com" : (process.env.ANTHROPIC_BASE_URL || undefined),
  });
  return anthropic as unknown as MessagesClient;
}
