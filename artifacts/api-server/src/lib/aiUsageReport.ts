// Where the Anthropic call sites (lib/voiceBrain.ts, lib/homeCheckModel.ts)
// say what an answer used. No database and no imports, so those modules and
// their tests stay light: with nobody listening it does nothing.
// lib/aiUsage.ts listens once the server is up. Numbers and the model's name
// only.

export interface AnthropicUsageSample {
  /** The model that answered (a fallback may differ from the one asked). */
  model: string | null;
  /** Anthropic's own `usage` object, untouched. */
  usage: unknown;
}

type Listener = (sample: AnthropicUsageSample) => void;
let listener: Listener | null = null;

export function onAnthropicUsage(next: Listener | null): void {
  listener = next;
}

/** Never throws: counting must not break a call. */
export function reportAnthropicUsage(model: string | null | undefined, usage: unknown): void {
  if (!listener) return;
  try {
    listener({ model: model ?? null, usage: usage ?? null });
  } catch {
    // Not counted.
  }
}

type LiveListener = (sample: { model: string; seconds: number }) => void;
let liveListener: LiveListener | null = null;

export function onLiveTranscription(next: LiveListener | null): void {
  liveListener = next;
}

/** A live transcription stream ended: how much audio went to OpenAI (billed by the minute). */
export function reportLiveTranscription(model: string, seconds: number): void {
  if (!liveListener || !(seconds > 0)) return;
  try {
    liveListener({ model, seconds });
  } catch {
    // Not counted.
  }
}
