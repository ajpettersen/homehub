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
// Claude-only differences, all on the side of doing less: plain words
// (no say call) get the strictest kind that fits (voiceAi.ts), a refusal or
// any stop but a normal one never acts, and there is no refusal fallback
// (Haiku 5.5 has none; a declined request gets the screen's fixed
// "ask a grown-up" reply, which is what a kids' screen should say).
import Anthropic from "@anthropic-ai/sdk";

/** One tool call from a round, with its arguments parsed (null if they weren't valid JSON). */
export interface BrainCall {
  id: string;
  name: string;
  args: unknown;
}

export interface BrainStep {
  calls: BrainCall[];
  /** Plain words instead of a tool call (Claude, whose tool use can't be forced on newer models). */
  text: string | null;
  /** The model's own safety refusal. */
  refused: boolean;
}

export interface BrainTurn {
  role: "user" | "assistant";
  content: string;
}

/** One request's conversation with the model. */
export interface BrainSession {
  /** One model round. Throws if the call fails (never retried). */
  next(): Promise<BrainStep>;
  /** The results of the last round's calls, in the same order. */
  answer(results: Array<{ id: string; output: string }>): void;
}

export interface VoiceBrain {
  name: "openai" | "claude";
  model: string;
  start(system: string, turns: BrainTurn[]): BrainSession;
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

export function claudeTools(tools: FunctionTool[]): Anthropic.Messages.Tool[] {
  return tools.map((tool, index) => ({
    name: tool.name,
    description: tool.description,
    input_schema: claudeSchema(tool.parameters) as Anthropic.Messages.Tool.InputSchema,
    strict: true,
    // The tools and the system prompt never change, so they're cached together (the last tool marks the end).
    ...(index === tools.length - 1 ? { cache_control: { type: "ephemeral" as const } } : {}),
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

/** The part of the Anthropic SDK this uses (a fake stands in for it in tests). */
export interface MessagesClient {
  messages: {
    create(body: Anthropic.Messages.MessageCreateParamsNonStreaming, options: { timeout: number; maxRetries: number }): Promise<Pick<Anthropic.Messages.Message, "content" | "stop_reason">>;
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

export function claudeBrain(client: MessagesClient, settings: { model: ClaudeBrainModel; tools: FunctionTool[]; maxOutputTokens: number; timeoutMs: number }): VoiceBrain {
  const tools = claudeTools(settings.tools);
  return {
    name: "claude",
    model: settings.model,
    start(system, turns) {
      const messages = claudeMessages(turns);
      // The same bytes every request, so tools + system stay one cached prefix.
      const cachedSystem: Anthropic.Messages.TextBlockParam[] = [{ type: "text", text: `${system}\n${CLAUDE_SAY_RULE}`, cache_control: { type: "ephemeral" } }];
      return {
        async next() {
          const message = await client.messages.create({
            model: settings.model,
            max_tokens: settings.maxOutputTokens,
            system: cachedSystem,
            tools,
            // Forcing a tool call isn't allowed on Sonnet 5.5 (and skips thinking on
            // Haiku 5.5); the prompt asks for say, and strict keeps arguments to the schema.
            tool_choice: { type: "auto" },
            // No `thinking` field: both models then run adaptive thinking, and
            // effort "low" (Haiku 5.5's default is "medium") makes it think
            // little or not at all on simple requests. That's Anthropic's advice
            // for latency-sensitive routes on these models, rather than
            // turning thinking off: with it off, a model can skip a tool call it
            // needs or write one as text, and Sonnet 5.5 refuses "disabled".
            output_config: { effort: "low" },
            messages,
          }, { timeout: settings.timeoutMs, maxRetries: 0 });
          // A refusal can cut a tool call off part-way: never run that turn's tools.
          if (message.stop_reason === "refusal") return { calls: [], text: null, refused: true };
          // Passed back whole (thinking blocks included, unchanged) so the next round's history stays append-only.
          messages.push({ role: "assistant", content: message.content as Anthropic.Messages.ContentBlockParam[] });
          // A tool call cut off at max_tokens may parse as a partial object: don't run it. Same for any other stop.
          if (!ACTING_STOPS.has(String(message.stop_reason))) return { calls: [], text: null, refused: false };
          const calls = message.content
            .filter((block): block is Anthropic.Messages.ToolUseBlock => block.type === "tool_use")
            .map(block => ({ id: block.id, name: block.name, args: block.input ?? null }));
          const text = message.content
            .filter((block): block is Anthropic.Messages.TextBlock => block.type === "text")
            .map(block => block.text)
            .join(" ")
            .trim();
          return { calls, text: text || null, refused: false };
        },
        answer(results) {
          messages.push({
            role: "user",
            content: results.map(result => ({ type: "tool_result" as const, tool_use_id: result.id, content: result.output })),
          });
        },
      };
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
