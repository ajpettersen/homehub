// What each paid OpenAI call used, told to whoever is listening (the API
// server's lib/aiUsage.ts, which adds it up and prices it). Counted here, at
// the one client every call goes through, so a new call site can't be missed.
//
// Watching never changes a request or what its answer says, and never throws
// into the call. A JSON answer is the same Response, with a copy read on the
// side (at most 2 MB) for its `usage` block. A streamed answer is handed on
// through a pass-through body that looks at each piece as the caller reads
// it: nothing is buffered, and the caller stopping (its signal, or cancelling
// the body) stops OpenAI at once. Only numbers and the model's name leave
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
  if (!event || typeof event !== "object") return;
  const model = event.model ?? event.response?.model;
  if (!found.model && typeof model === "string") found.model = model;
  const usage = event.usage ?? event.response?.usage;
  if (usage) found.usage = usage;
}

/** Feeds a streamed answer's bytes to readEventLine, a line at a time. */
function lineReader(found: Found): { push: (bytes: Uint8Array) => void; end: () => void } {
  const decoder = new TextDecoder();
  let rest = "";
  return {
    push(bytes) {
      rest += decoder.decode(bytes, { stream: true });
      const lines = rest.split("\n");
      rest = lines.pop() ?? "";
      // One event line is a few hundred bytes; a "line" this long isn't one.
      if (rest.length > 1_000_000) rest = "";
      for (const line of lines) readEventLine(line.trimEnd(), found);
    },
    end() {
      if (rest) readEventLine(rest.trimEnd(), found);
      rest = "";
    },
  };
}

/**
 * The same streamed answer, with each piece looked at as the caller reads it.
 * Pieces are pulled only when the caller asks, so nothing piles up, and the
 * caller cancelling cancels OpenAI's stream straight away. `done` is told
 * once, however it ends (finished, cancelled, or broken).
 */
function watchedStream(response: Response, done: (found: Found) => void): Response {
  const found: Found = { model: null, usage: null, webSearches: 0 };
  const lines = lineReader(found);
  // Taken at once, on purpose: Node lets go of an unlocked body when its
  // Response is collected, and nothing else holds the original Response once
  // this returns. Don't make this lazy.
  const reader = response.body!.getReader();
  let told = false;
  const finish = () => {
    if (told) return;
    told = true;
    try {
      lines.end();
    } catch {
      // The last line wasn't one: counted with what was read before it.
    }
    try {
      done(found);
    } catch {
      // Counting must never break a call.
    }
  };
  // However it ends, even when nobody is reading at that moment (the caller's
  // signal with no read waiting). A turn later, so the last piece, which has
  // the usage, has been looked at first.
  const later = () => {
    const timer = setTimeout(finish, 0);
    (timer as { unref?: () => void }).unref?.();
  };
  reader.closed.then(later, later);
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done: ended, value } = await reader.read();
        if (ended) {
          finish();
          controller.close();
          return;
        }
        try {
          lines.push(value);
        } catch {
          // Not counted; the caller still gets its piece.
        }
        controller.enqueue(value);
      } catch (err) {
        finish();
        controller.error(err);
      }
    },
    cancel(reason) {
      finish();
      return reader.cancel(reason);
    },
  }, { highWaterMark: 0 });
  let passed: Response;
  try {
    passed = new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
  } catch {
    // Couldn't be wrapped: hand the answer on as it came, uncounted.
    told = true;
    reader.releaseLock();
    return response;
  }
  // A made Response has no address of its own; keep the real one for anyone who reads it.
  for (const key of ["url", "redirected"] as const) {
    try {
      Object.defineProperty(passed, key, { value: response[key] });
    } catch {
      // Left as made.
    }
  }
  return passed;
}

/** The most of a JSON answer read on the side. Past it the copy is let go and the call counted without usage. */
const SIDE_READ_MAX_BYTES = 2_000_000;
const SIDE_READ_MAX_MS = 120_000;

/** A JSON answer's copy, read up to the cap; throws past it or when it isn't JSON. */
async function readJsonCopy(copy: Response): Promise<Found> {
  const reader = copy.body!.getReader();
  const timer = setTimeout(() => void reader.cancel().catch(() => undefined), SIDE_READ_MAX_MS);
  (timer as { unref?: () => void }).unref?.();
  try {
    const decoder = new TextDecoder();
    let text = "";
    let bytes = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > SIDE_READ_MAX_BYTES) {
        void reader.cancel().catch(() => undefined);
        throw new Error("too large");
      }
      text += decoder.decode(value, { stream: true });
    }
    return readAnswer(JSON.parse(text + decoder.decode()));
  } finally {
    clearTimeout(timer);
  }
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

/** Arranges for the answer to be counted, and returns the Response to hand to the caller (the same one unless it's a stream). */
function watch(input: unknown, init: { method?: string; body?: unknown } | undefined, response: Response): Response {
  if (!listener || !response.ok) return response;
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : (input as { url?: string })?.url ?? "";
  const endpoint = endpointFor(url);
  if (!endpoint) return response;
  const method = (init?.method ?? (input as { method?: string })?.method ?? "GET").toUpperCase();
  if (method !== "POST") return response;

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
    return response;
  }

  const type = response.headers.get("content-type") ?? "";
  const streamed = type.includes("text/event-stream");
  const asked: ReturnType<typeof formFacts> = endpoint === "transcription" ? formFacts(init?.body) : { model: null };
  const clip = asked.audioBytes !== undefined ? { audioBytes: asked.audioBytes, audioType: asked.audioType } : {};
  if (!response.body || (!streamed && !type.includes("json"))) {
    reportOpenAiUsage({ endpoint, model: asked.model, usage: null, ...clip });
    return response;
  }
  const report = (found: Found) => reportOpenAiUsage({
    endpoint,
    model: found.model ?? asked.model,
    usage: found.usage,
    ...clip,
    ...(found.webSearches ? { webSearches: found.webSearches } : {}),
  });
  // A stream cut short is still a call, counted with whatever it had said by then.
  if (streamed) return watchedStream(response, report);
  void readJsonCopy(response.clone()).then(
    report,
    // The caller gave up, or the answer wasn't what it claimed: the call is still counted.
    () => reportOpenAiUsage({ endpoint, model: asked.model, usage: null, ...clip }),
  );
  return response;
}

/**
 * `fetch`, with each paid answer's usage reported on the side. Stop a streamed
 * call by its signal or by cancelling its body; either stops OpenAI at once.
 */
export function countingFetch(inner: typeof fetch = globalThis.fetch): typeof fetch {
  return (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const response = await inner(input, init);
    try {
      return watch(input, init as { method?: string; body?: unknown } | undefined, response);
    } catch {
      // Counting must never break a call.
      return response;
    }
  }) as typeof fetch;
}
