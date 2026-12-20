// Home check: asks Claude one question with pictures and gets JSON back.
// The only place a home check photo leaves the server, and it goes only to
// Anthropic. Nothing here logs a photo, a prompt or an answer: callers get a
// short problem code and numbers.
import Anthropic from "@anthropic-ai/sdk";
import { reportAnthropicUsage } from "./aiUsageReport";

export const HOME_CHECK_MODELS = ["claude-opus-5-5", "claude-fable-5-2"] as const;
export type HomeCheckModel = typeof HOME_CHECK_MODELS[number];

/** HOME_CHECK_MODEL picks between the two the quality test compared; anything else is Opus 5.5. */
export function homeCheckModel(env: NodeJS.ProcessEnv = process.env): HomeCheckModel {
  const wanted = (env.HOME_CHECK_MODEL ?? "").trim();
  return (HOME_CHECK_MODELS as readonly string[]).includes(wanted) ? wanted as HomeCheckModel : "claude-opus-5-5";
}

/** Made-up answers and no model at all, for local work. Ignored in production. */
export const homeCheckIsFake = (env: NodeJS.ProcessEnv = process.env) => env.NODE_ENV !== "production" && env.HOME_CHECK_FAKE === "1";

let standIn: AskModel | null = null;
/** Tests only: answer with this instead of a model (null puts the real one back). Code can reach it, a request can't. */
export function useHomeCheckModel(ask: AskModel | null): void {
  standIn = ask;
}

export const homeCheckReady = (env: NodeJS.ProcessEnv = process.env) => !!standIn || homeCheckIsFake(env) || !!env.ANTHROPIC_API_KEY;

export type AskPart = { image: Buffer } | { text: string };
export type AskProblem = "declined" | "cut_off" | "unreadable" | "busy" | "no_key" | "failed";
export type Asked =
  | { ok: true; json: unknown; ms: number; inputTokens: number; outputTokens: number }
  | { ok: false; problem: AskProblem; ms: number; status?: number };

export interface AskInput {
  kind: "questions" | "photo" | "summary" | "plan";
  /** The instructions: fixed text only. */
  system: string;
  /** What the app knows about the home (homeData). Sent as quoted user content, never as instructions. */
  data: string;
  parts: AskPart[];
  schema: Record<string, unknown>;
}

export type AskModel = (input: AskInput) => Promise<Asked>;

let client: Anthropic | null = null;
function anthropic(): Anthropic {
  client ??= new Anthropic({
    apiKey: process.env.ANTHROPIC_API_KEY,
    // A local fake may stand in outside production, never in it.
    baseURL: process.env.NODE_ENV === "production" ? "https://api.anthropic.com" : (process.env.ANTHROPIC_BASE_URL || undefined),
    // A photo review takes 5 to 40 seconds. One retry on a dropped connection or a busy answer.
    timeout: 150_000,
    maxRetries: 1,
    // Never "debug", whatever ANTHROPIC_LOG says: that level prints requests, photos included.
    logLevel: "warn",
  });
  return client;
}

export const askHomeCheckModel: AskModel = async (input) => {
  if (standIn) return standIn(input);
  if (homeCheckIsFake()) return fakeHomeCheckAnswer(input);
  const started = Date.now();
  if (!process.env.ANTHROPIC_API_KEY) return { ok: false, problem: "no_key", ms: 0 };
  try {
    const response = await anthropic().beta.messages.create({
      model: homeCheckModel(),
      max_tokens: 16000,
      system: input.system,
      messages: [{
        role: "user",
        content: [
          // The same instructions and home data go with every photo of a visit, so they are cached up to here.
          { type: "text" as const, text: `<home_data>\n${input.data}\n</home_data>`, cache_control: { type: "ephemeral" as const } },
          ...input.parts.map(part => "image" in part
            ? { type: "image" as const, source: { type: "base64" as const, media_type: "image/jpeg" as const, data: part.image.toString("base64") } }
            : { type: "text" as const, text: part.text }),
        ],
      }],
      // Thinking is adaptive on both models; effort sets how hard it looks.
      output_config: { effort: "high", format: { type: "json_schema", schema: input.schema } },
      // If the model declines a photo for policy reasons, Anthropic retries it
      // on its default substitute instead of leaving a hole in the report.
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
    });
    const ms = Date.now() - started;
    // What it used, for the AI usage card: numbers and the model's name only (lib/aiUsage.ts).
    reportAnthropicUsage(response.model, response.usage);
    if (response.stop_reason === "refusal") return { ok: false, problem: "declined", ms };
    if (response.stop_reason === "max_tokens") return { ok: false, problem: "cut_off", ms };
    // Only an answer the model finished by itself is read.
    if (response.stop_reason !== "end_turn") return { ok: false, problem: "failed", ms };
    const text = response.content.map(block => block.type === "text" ? block.text : "").join("");
    try {
      return { ok: true, json: JSON.parse(text), ms, inputTokens: response.usage.input_tokens + (response.usage.cache_read_input_tokens ?? 0) + (response.usage.cache_creation_input_tokens ?? 0), outputTokens: response.usage.output_tokens };
    } catch {
      return { ok: false, problem: "unreadable", ms };
    }
  } catch (error) {
    const ms = Date.now() - started;
    if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) return { ok: false, problem: "no_key", ms, status: error.status };
    if (error instanceof Anthropic.RateLimitError) return { ok: false, problem: "busy", ms, status: 429 };
    if (error instanceof Anthropic.APIError) return { ok: false, problem: (error.status ?? 0) >= 500 ? "busy" : "failed", ms, status: error.status };
    return { ok: false, problem: "failed", ms };
  }
};

// ── made-up answers (HOME_CHECK_FAKE=1, never in production) ──────────────────

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export async function fakeHomeCheckAnswer(input: AskInput): Promise<Asked> {
  await wait(Number(process.env.HOME_CHECK_FAKE_MS ?? 700));
  const numbers = input.parts.flatMap(part => "text" in part ? [...part.text.matchAll(/Photo (\d+)/g)].map(match => match[1]) : []);
  const ok = (json: unknown): Asked => ({ ok: true, json, ms: 700, inputTokens: 1000, outputTokens: 300 });
  if (input.kind === "questions") {
    return ok({
      questions: [
        { photo: numbers[0] ?? "", question: "Has this spot ever been wet?", options: ["Never", "Once or twice", "Often"], why: "A stain that comes back points at an active leak." },
        { photo: numbers[1] ?? "", question: "When was this last serviced?", options: ["This year", "A few years ago", "Never"], why: "Decides whether service is due now." },
        { photo: "", question: "Is anyone home all winter?", options: ["Yes", "Mostly", "No"], why: "An empty house changes the freeze advice." },
      ],
    });
  }
  if (input.kind === "plan") {
    // The built-in list arrives as JSON in the first part; the stills are numbered from 1.
    const listed = input.parts.flatMap(part => "text" in part && part.text.startsWith("The built-in list") ? [part.text.slice(part.text.indexOf("[")) ] : []);
    const keys: string[] = listed.length ? (JSON.parse(listed[0]) as Array<{ key: string }>).map(spot => spot.key) : [];
    const stills = input.parts.filter(part => "image" in part).length;
    return ok({
      summary: "Made-up: a two-storey house with a gas furnace and water heater in a basement utility room.",
      standard: keys.map((key, index) => key === "softener" || key === "sump"
        ? { key, verdict: "not_here", frame: 0, where: "", reason: key === "sump" ? "Made-up: the basement floor has no pit or pump anywhere in the stills." : "Made-up: no softener beside the water heater or anywhere on the water line." }
        : index % 3 === 2
          ? { key, verdict: "not_seen", frame: 0, where: "", reason: "" }
          : { key, verdict: "seen", frame: stills ? (index % stills) + 1 : 0, where: "Made-up: utility room, left of the furnace", reason: "" }),
      extra: [
        { title: "Radon fan", area: "Mechanical", frame: Math.min(2, stills), where: "Made-up: basement corner by the sump lid", how: "Made-up: the fan and the gauge on its pipe, close enough to read the gauge.", look: "Made-up: the gauge reading, cracks in the pipe, whether the fan is running." },
        { title: "Garage ceiling stain", area: "Building", frame: Math.min(3, stills), where: "Made-up: above the second parking spot", how: "Made-up: the whole stain with a little ceiling around it.", look: "Made-up: whether the stain has grown or darkened, sagging, fresh drip marks." },
      ],
    });
  }
  if (input.kind === "summary") {
    return ok({
      headline: "Made-up report: mostly in good shape, with one thing to deal with soon.",
      items: [
        { title: "Made-up: corrosion at a fitting", severity: "this_season", photos: numbers.slice(0, 1), reasoning: "It is the only thing here that gets worse by itself.", next_step: "Have the fitting replaced before spring." },
        { title: "Made-up: a seam to keep an eye on", severity: "watch", photos: numbers.slice(1, 2), reasoning: "No sign of water yet.", next_step: "Photograph it again next visit." },
      ],
      equipment: [{ kind: "Water heater", made: "2014", note: "Made-up: about 12 years old; start planning for a replacement." }],
      next_time: ["Made-up: the attic hatch, to check for frost."],
    });
  }
  const size = /(\d+)×(\d+) pixels/.exec(input.parts.map(part => "text" in part ? part.text : "").join(" "));
  const w = Number(size?.[1] ?? 1000);
  const h = Number(size?.[2] ?? 1000);
  const odd = Number(numbers[0] ?? 1) % 3;
  const hadEarlier = input.parts.filter(part => "image" in part).length > 1;
  return ok({
    subject: "Made-up: a spot in the home",
    photo_quality: odd === 2 ? "retake" : "good",
    retake_tip: odd === 2 ? "Made-up: get closer and turn the flash on." : "",
    equipment: odd === 1
      ? { label_read: true, kind: "Water heater", make: "Made-up Co", model: "MU-50", serial: "1423A00000", made: "June 2014", made_how: "Made-up: decoded from the serial." }
      : { label_read: false, kind: "", make: "", model: "", serial: "", made: "", made_how: "" },
    since_last: hadEarlier ? "Made-up: the mark is a little wider than last time." : "",
    findings: odd === 0 ? [] : [{
      title: odd === 1 ? "Made-up: corrosion at a fitting" : "Made-up: a seam that is opening",
      severity: odd === 1 ? "this_season" : "watch",
      evidence: "Made-up: the green and white crust in the outlined area.",
      has_box: true,
      box: { x1: Math.round(w * 0.3), y1: Math.round(h * 0.35), x2: Math.round(w * 0.6), y2: Math.round(h * 0.7) },
      why_it_matters: "Made-up: a fitting like this usually drips before it fails.",
      action: "Made-up: have a plumber replace the fitting.",
      who: "pro", cost_low_usd: 150, cost_high_usd: 300, confidence: "medium", category: "water",
    }],
    looks_fine: odd === 0 ? "Made-up: everything in this photo looks dry and sound." : "",
    cant_tell: odd === 1 ? ["Made-up: whether the floor under it is damp; a photo of the base would show."] : [],
  });
}
