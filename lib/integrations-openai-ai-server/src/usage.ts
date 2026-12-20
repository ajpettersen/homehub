// What each paid OpenAI call used, told to whoever is listening (the API
// server's lib/aiUsage.ts, which adds it up and prices it). Counted here, at
// the one client every call goes through, so a new call site can't be missed.
//
// Watching never changes a request or its answer and never throws into the
// call: the caller gets the same Response it would have, and a copy is read
// on the side for its `usage` block. Only numbers and the model's name leave
// this file, never what was asked or answered.

export type OpenAiEndpoint = "chat" | "responses" | "transcription" | "image" | "realtime" | "live-transcription";

export interface OpenAiUsageSample {
  endpoint: OpenAiEndpoint;
  /** As OpenAI names it in the answer (may carry a date suffix); null when it couldn't be told. */
  model: string | null;
  /** OpenAI's own `usage` object, untouched; null when the answer had none. */
  usage: unknown;
  /** Audio sent for transcription, when OpenAI didn't say how long it was. */
  audioBytes?: number;
  audioType?: string | null;
  /** Seconds of audio, when the caller knows (live transcription). */
  seconds?: number;
  /** Built-in web searches the answer ran (billed per call). */
  webSearches?: number;
  /** Pictures asked for. */
  images?: number;
}

type Listener = (sample: OpenAiUsageSample) => void;
let listener: Listener | null = null;

/** One listener for the whole process; null stops listening. */
export function onOpenAiUsage(next: Listener | null): void {
  listener = next;
}

/** For the calls that don't go through fetch (the Realtime sockets). Never throws. */
export function reportOpenAiUsage(sample: OpenAiUsageSample): void {
  if (!listener) return;
  try {
    listener(sample);
  } catch {
    // Counting must never break a call.
  }
}

const COUNTED: Array<[RegExp, OpenAiEndpoint]> = [
  [/\/chat\/completions$/, "chat"],
  [/\/responses$/, "responses"],
  [/\/audio\/transcriptions$/, "transcription"],
  [/\/images\/(?:generations|edits)$/, "image"],
];

export function endpointFor(url: string): OpenAiEndpoint | null {
  let path: string;
  try {
    path = new URL(url).pathname;
  } catch {
    return null;
  }
  return COUNTED.find(([pattern]) => pattern.test(path))?.[1] ?? null;
}

interface Found {
  model: string | null;
  usage: unknown;
  webSearches: number;
}

/** A finished JSON answer: its model, usage, and how many web searches it ran. */
export function readAnswer(body: unknown): Found {
  const answer = (body ?? {}) as { model?: unknown; usage?: unknown; output?: unknown };
  const output = Array.isArray(answer.output) ? answer.output : [];
  return {
    model: typeof answer.model === "string" ? answer.model : null,
    usage: answer.usage ?? null,
    webSearches: output.filter(item => (item as { type?: unknown } | null)?.type === "web_search_call").length,
  };
}

/**
 * A streamed answer, line by line: the model from the first event that names
 * one, and the last usage block (chat completions put it in the final chunk
 * when asked with stream_options.include_usage; the Responses API in
 * response.completed).
 */
export function readEventLine(line: string, found: Found): void {
  if (!line.startsWith("data:")) return;
  const data = line.slice(5).trim();
  if (!data || data === "[DONE]") return;
  const hasUsage = data.includes('"usage"');
  if (found.model && !hasUsage) return;
  let event: { model?: unknown; usage?: unknown; response?: { model?: unknown; usage?: unknown } };
  try {
    event = JSON.parse(data);
  } catch {
    return;
  }
  const model = event.model ?? event.response?.model;
  if (!found.model && typeof model === "string") found.model = model;
  const usage = event.usage ?? event.response?.usage;
  if (usage) found.usage = usage;
}

async function readStream(response: Response): Promise<Found> {
  const found: Found = { model: null, usage: null, webSearches: 0 };
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let rest = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    rest += decoder.decode(value, { stream: true });
    const lines = rest.split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) readEventLine(line.trimEnd(), found);
  }
  if (rest) readEventLine(rest.trimEnd(), found);
  return found;
}

/** What a multipart request says about itself without reading the audio. */
function formFacts(body: unknown): { model: string | null; audioBytes?: number; audioType?: string | null } {
  const form = body as { get?: (name: string) => unknown } | null;
  if (!form || typeof form.get !== "function") return { model: null };
  const model = form.get("model");
  const file = form.get("file") as { size?: unknown; type?: unknown } | null;
  return {
    model: typeof model === "string" ? model : null,
    ...(file && typeof file.size === "number" ? { audioBytes: file.size, audioType: typeof file.type === "string" ? file.type : null } : {}),
  };
}

function watch(input: unknown, init: { method?: string; body?: unknown } | undefined, response: Response): void {
  if (!listener || !response.ok) return;
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : (input as { url?: string })?.url ?? "";
  const endpoint = endpointFor(url);
  if (!endpoint) return;
  const method = (init?.method ?? (input as { method?: string })?.method ?? "GET").toUpperCase();
  if (method !== "POST") return;

  // A picture comes back as megabytes of base64: count the call, don't read it twice.
  if (endpoint === "image") {
    let model: string | null = null;
    let images = 1;
    if (typeof init?.body === "string") {
      try {
        const asked = JSON.parse(init.body) as { model?: unknown; n?: unknown };
        if (typeof asked.model === "string") model = asked.model;
        if (typeof asked.n === "number" && asked.n > 0 && asked.n <= 10) images = Math.floor(asked.n);
      } catch {
        // Counted without a model.
      }
    } else {
      model = formFacts(init?.body).model;
    }
    reportOpenAiUsage({ endpoint, model, usage: null, images });
    return;
  }

  const type = response.headers.get("content-type") ?? "";
  const streamed = type.includes("text/event-stream");
  if (!response.body || (!streamed && !type.includes("json"))) {
    reportOpenAiUsage({ endpoint, ...formFacts(init?.body), usage: null });
    return;
  }
  const asked: ReturnType<typeof formFacts> = endpoint === "transcription" ? formFacts(init?.body) : { model: null };
  const copy = response.clone();
  const reading: Promise<Found> = streamed ? readStream(copy) : copy.json().then(readAnswer);
  void reading.then(
    found => reportOpenAiUsage({
      endpoint,
      model: found.model ?? asked.model,
      usage: found.usage,
      ...(asked.audioBytes !== undefined ? { audioBytes: asked.audioBytes, audioType: asked.audioType } : {}),
      ...(found.webSearches ? { webSearches: found.webSearches } : {}),
    }),
    // The caller gave up, or the answer wasn't what it claimed: the call is still counted.
    () => reportOpenAiUsage({
      endpoint,
      model: asked.model,
      usage: null,
      ...(asked.audioBytes !== undefined ? { audioBytes: asked.audioBytes, audioType: asked.audioType } : {}),
    }),
  );
}

/** `fetch`, with each paid answer's usage reported on the side. */
export function countingFetch(inner: typeof fetch = globalThis.fetch): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const response = await inner(input, init);
    try {
      watch(input, init as { method?: string; body?: unknown } | undefined, response);
    } catch {
      // Counting must never break a call.
    }
    return response;
  }) as typeof fetch;
}
