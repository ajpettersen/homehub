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
// data as quoted user content, OpenAI moderation of everything said or
// saved, caps, no retries on paid calls, no transcripts in logs.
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

export function claudeBrain(client: MessagesClient, settings: { model: ClaudeBrainModel; tools: FunctionTool[]; maxOutputTokens: number; timeoutMs: number }): VoiceBrain {
  const tools = claudeTools(settings.tools);
  return {
    name: "claude",
    model: settings.model,
    start(system, turns) {
      const messages = claudeMessages(turns);
      return {
        async next() {
          const message = await client.messages.create({
            model: settings.model,
            max_tokens: settings.maxOutputTokens,
            system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
            tools,
            // Forcing a tool call isn't allowed on the newer models; the prompt asks for one and strict keeps the arguments to the schema.
            tool_choice: { type: "auto" },
            // Voice wants the first word fast: no thinking. Haiku turns it off with
            // "disabled", Sonnet 5.5 with "between_tools" (both at low effort).
            thinking: settings.model === "claude-sonnet-5-5" ? { type: "between_tools" } : { type: "disabled" },
            output_config: { effort: "low" },
            messages,
          }, { timeout: settings.timeoutMs, maxRetries: 0 });
          // A refusal can cut a tool call off part-way: never run that turn's tools.
          if (message.stop_reason === "refusal") return { calls: [], text: null, refused: true };
          messages.push({ role: "assistant", content: message.content as Anthropic.Messages.ContentBlockParam[] });
          // A tool call cut off at max_tokens may parse as a partial object: don't run it.
          if (message.stop_reason === "max_tokens") return { calls: [], text: null, refused: false };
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
