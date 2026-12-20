// What HomeHub's paid AI calls cost, and when the owner is told. Pure rules:
// no database, no network (lib/aiUsage.ts does the adding up and
// lib/parentAlerts.ts the telling). Test: test:ai-usage-rules.
//
// Every paid answer says what it used (tokens, or seconds of audio). That is
// priced here at the provider's list price the moment it's recorded, so a
// later price change doesn't rewrite history. A model with no price below is
// never counted as free: its calls are kept as "unpriced" and the Settings
// card says so.

// ── which part of the app ────────────────────────────────────────────────────

/** Calls nobody's request started (timers, jobs). */
export const BACKGROUND_FEATURE = "background";
export const SPEECH_FEATURE = "kiosk/speech";
export const LIVE_FEATURE = "kiosk/live-transcription";

const ID_LIKE = /^(?:\d+|[0-9a-f]{16,}|[0-9a-f]{8}-[0-9a-f-]{27})$/i;
const SAFE_SEGMENT = /^[a-z][a-z0-9-]{0,39}$/;

/**
 * A short name for the part of the app a route belongs to, from the route's
 * pattern as written in the code ("/kiosk/voice/command", "/workouts/:id/coach";
 * lib/aiUsageScope.ts gives it the matched route, never the address someone
 * asked for): "ai/chat", "kiosk/voice", "workouts". Parameters and ids are
 * dropped and anything odd falls back to "other", so the set of names is as
 * small as the route list.
 */
export function featureForPath(path: string): string {
  const segments = path.split("?")[0]!.split("/").filter(Boolean).map(segment => segment.toLowerCase());
  if (segments[0] === "api") segments.shift();
  const named = segments.filter(segment => !ID_LIKE.test(segment) && !/^[:*(]/.test(segment));
  const first = named[0];
  if (!first || !SAFE_SEGMENT.test(first)) return "other";
  const second = named[1];
  const deep = first === "ai" || first === "kiosk";
  if (deep && second && SAFE_SEGMENT.test(second)) return `${first}/${second}`;
  return first;
}

const FEATURE_PATTERN = /^[a-z][a-z0-9-]{0,39}(?:\/[a-z][a-z0-9-]{0,39})?$/;

/** A feature name fit to store: the fixed shape above, else "other". */
export function cleanFeature(feature: string | null | undefined): string {
  return feature && FEATURE_PATTERN.test(feature) ? feature : "other";
}

// ── what was used ────────────────────────────────────────────────────────────

/** Everything a call can be billed for. Tokens unless it says otherwise. */
export interface UsageCounts {
  /** Text (and image) input that wasn't read from a cache. */
  input: number;
  cachedInput: number;
  /** Anthropic only: input written to its cache, for 5 minutes or an hour. */
  cacheWrite5m: number;
  cacheWrite1h: number;
  output: number;
  /** Realtime speech only. */
  audioInput: number;
  cachedAudioInput: number;
  audioOutput: number;
  /** Audio billed by the minute (transcription). */
  seconds: number;
  /** Built-in web searches, billed per call. */
  searches: number;
  images: number;
}

export const NO_USAGE: Readonly<UsageCounts> = Object.freeze({
  input: 0, cachedInput: 0, cacheWrite5m: 0, cacheWrite1h: 0, output: 0,
  audioInput: 0, cachedAudioInput: 0, audioOutput: 0, seconds: 0, searches: 0, images: 0,
});

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.min(Math.floor(value), 1_000_000_000) : 0;
}

type Loose = Record<string, unknown> | null | undefined;
const part = (value: unknown): Loose => (value && typeof value === "object" ? value as Record<string, unknown> : null);

/**
 * Seconds of audio in a clip OpenAI didn't time for us, from its size: the
 * wall screen sends Ogg Opus at 24 kbps (3 KB a second) or 16 kHz 16-bit WAV
 * (32 KB a second). Clips are at most 12 s; anything else is called 6 s.
 */
export function secondsFromClip(bytes: number | undefined, type: string | null | undefined): number {
  if (!bytes || bytes <= 0) return 6;
  const perSecond = /wav/i.test(type ?? "") ? 32_000 : /ogg|opus|webm/i.test(type ?? "") ? 3_000 : 0;
  if (!perSecond) return 6;
  return Math.max(1, Math.min(60, Math.ceil(bytes / perSecond)));
}

export interface OpenAiSampleLike {
  endpoint: string;
  usage: unknown;
  audioBytes?: number;
  audioType?: string | null;
  seconds?: number;
  webSearches?: number;
  images?: number;
}

/**
 * OpenAI's usage block as counts, or null when the answer carried none (the
 * call is then kept as unpriced rather than free). Chat completions and the
 * Responses API count cached input inside the input total; Realtime splits
 * text from audio.
 */
export function openAiCounts(sample: OpenAiSampleLike): UsageCounts | null {
  const usage = part(sample.usage);
  const searches = count(sample.webSearches);
  if (sample.endpoint === "image") return { ...NO_USAGE, images: Math.max(1, count(sample.images)) };
  if (sample.endpoint === "live-transcription") return { ...NO_USAGE, seconds: count(sample.seconds) };
  if (sample.endpoint === "transcription") {
    const timed = usage && usage.type === "duration" ? count(usage.seconds) : 0;
    return { ...NO_USAGE, seconds: timed || secondsFromClip(sample.audioBytes, sample.audioType) };
  }
  if (!usage) return null;
  if (sample.endpoint === "realtime") {
    const input = part(usage.input_token_details);
    const cached = part(input?.cached_tokens_details);
    const output = part(usage.output_token_details);
    const cachedText = count(cached?.text_tokens);
    const cachedAudio = count(cached?.audio_tokens);
    return {
      ...NO_USAGE,
      input: Math.max(0, count(input?.text_tokens) + count(input?.image_tokens) - cachedText),
      cachedInput: cachedText,
      audioInput: Math.max(0, count(input?.audio_tokens) - cachedAudio),
      cachedAudioInput: cachedAudio,
      output: count(output?.text_tokens),
      audioOutput: count(output?.audio_tokens),
    };
  }
  if (sample.endpoint === "responses") {
    const cached = count(part(usage.input_tokens_details)?.cached_tokens);
    return { ...NO_USAGE, input: Math.max(0, count(usage.input_tokens) - cached), cachedInput: cached, output: count(usage.output_tokens), searches };
  }
  const cached = count(part(usage.prompt_tokens_details)?.cached_tokens);
  return { ...NO_USAGE, input: Math.max(0, count(usage.prompt_tokens) - cached), cachedInput: cached, output: count(usage.completion_tokens), searches };
}

/**
 * Anthropic's usage block as counts. Its input_tokens already leaves out
 * cache reads and writes; writes come split by how long they're kept (all
 * counted as 5-minute when the split is missing).
 */
export function anthropicCounts(usage: unknown): UsageCounts | null {
  const block = part(usage);
  if (!block) return null;
  const written = count(block.cache_creation_input_tokens);
  const split = part(block.cache_creation);
  const hour = Math.min(written || Infinity, count(split?.ephemeral_1h_input_tokens));
  const fiveMinutes = split ? count(split.ephemeral_5m_input_tokens) : Math.max(0, written - hour);
  return {
    ...NO_USAGE,
    input: count(block.input_tokens),
    cachedInput: count(block.cache_read_input_tokens),
    cacheWrite5m: fiveMinutes,
    cacheWrite1h: hour,
    output: count(block.output_tokens),
  };
}

// ── what it costs ────────────────────────────────────────────────────────────

/** Dollars per million tokens, unless the name says otherwise. A missing kind costs nothing. */
export interface ModelPrice {
  input?: number;
  cachedInput?: number;
  cacheWrite5m?: number;
  cacheWrite1h?: number;
  output?: number;
  audioInput?: number;
  cachedAudioInput?: number;
  audioOutput?: number;
  /** Dollars per minute of audio. */
  perMinute?: number;
  /** Dollars per picture (an estimate: pictures are billed by tokens that vary with size and quality). */
  perImage?: number;
}

/**
 * List prices, checked 2026-12-20 against OpenAI's pricing page and
 * Anthropic's model table. Anthropic cache writes are 1.25x input for five
 * minutes and 2x for an hour. Picture prices are estimates (see
 * "Coloring pages": about a cent and a half a page). Change a model in the
 * code, add its price here; AI_PRICES_JSON in Railway overrides or adds
 * entries without a deploy ({"model-name": {"input": 1, "output": 5}}).
 */
export const LIST_PRICES: Readonly<Record<string, ModelPrice>> = Object.freeze({
  "gpt-5.6-luna": { input: 0.2, cachedInput: 0.02, output: 1.2 },
  "gpt-6.1-terra": { input: 1, cachedInput: 0.05, output: 5 },
  "gpt-realtime-2.1-mini": { input: 0.6, cachedInput: 0.06, output: 2.4, audioInput: 10, cachedAudioInput: 0.3, audioOutput: 20 },
  "gpt-transcribe": { perMinute: 0.0045 },
  "gpt-live-transcribe": { perMinute: 0.017 },
  "gpt-image-1-mini": { perImage: 0.015 },
  "gpt-image-1": { perImage: 0.04 },
  "claude-haiku-5-5": { input: 0.1, cachedInput: 0.01, cacheWrite5m: 0.125, cacheWrite1h: 0.2, output: 0.5 },
  "claude-sonnet-5-5": { input: 2, cachedInput: 0.1, cacheWrite5m: 2.5, cacheWrite1h: 4, output: 10 },
  "claude-opus-5-5": { input: 4, cachedInput: 0.2, cacheWrite5m: 5, cacheWrite1h: 8, output: 20 },
  "claude-fable-5-2": { input: 8, cachedInput: 0.2, cacheWrite5m: 10, cacheWrite1h: 16, output: 40 },
});

/** Dollars per built-in web search (OpenAI: $10 per 1,000 calls). */
export const WEB_SEARCH_USD = 0.01;

const PRICE_KEYS = ["input", "cachedInput", "cacheWrite5m", "cacheWrite1h", "output", "audioInput", "cachedAudioInput", "audioOutput", "perMinute", "perImage"] as const;

/** AI_PRICES_JSON, read strictly: model names and non-negative numbers only. Anything else is ignored. */
export function pricesFromEnv(raw: string | undefined): Record<string, ModelPrice> {
  if (!raw) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return {};
  }
  const out: Record<string, ModelPrice> = {};
  for (const [model, value] of Object.entries(part(parsed) ?? {})) {
    const given = part(value);
    if (!given || !/^[a-z0-9][a-z0-9.-]{1,60}$/.test(model)) continue;
    const price: ModelPrice = {};
    for (const key of PRICE_KEYS) {
      const amount = given[key];
      if (typeof amount === "number" && Number.isFinite(amount) && amount >= 0 && amount <= 10_000) price[key] = amount;
    }
    // An entry with no usable number would price the model at $0: leave it unpriced instead.
    if (Object.keys(price).length > 0) out[model] = price;
  }
  return out;
}

export function priceTable(env: NodeJS.ProcessEnv = process.env): Record<string, ModelPrice> {
  return { ...LIST_PRICES, ...pricesFromEnv(env.AI_PRICES_JSON) };
}

/**
 * The table's name for a model: itself, or the longest entry it starts with
 * followed by "-" (providers answer with dated names, "gpt-5.6-luna-2026-07-30").
 * Null when nothing fits: "gpt-image-1-mini" is never priced as "gpt-image-1".
 */
export function knownModel(model: string | null | undefined, table: Record<string, ModelPrice>): string | null {
  if (!model) return null;
  const name = model.toLowerCase();
  // Own entries only: a model called "constructor" isn't in the table.
  if (Object.hasOwn(table, name)) return name;
  let best: string | null = null;
  for (const key of Object.keys(table)) {
    if (name.startsWith(`${key}-`) && /^\d/.test(name.slice(key.length + 1)) && (!best || key.length > best.length)) best = key;
  }
  return best;
}

/** A model's name fit to store: letters, digits, dots and dashes, else "unknown". */
export function cleanModel(model: string | null | undefined): string {
  const name = (model ?? "").toLowerCase();
  return /^[a-z0-9][a-z0-9.-]{1,60}$/.test(name) ? name : "unknown";
}

/** Millionths of a dollar for one call's counts at one price. */
export function costMicros(counts: UsageCounts, price: ModelPrice): number {
  const tokens =
    counts.input * (price.input ?? 0)
    + counts.cachedInput * (price.cachedInput ?? 0)
    + counts.cacheWrite5m * (price.cacheWrite5m ?? 0)
    + counts.cacheWrite1h * (price.cacheWrite1h ?? 0)
    + counts.output * (price.output ?? 0)
    + counts.audioInput * (price.audioInput ?? 0)
    + counts.cachedAudioInput * (price.cachedAudioInput ?? 0)
    + counts.audioOutput * (price.audioOutput ?? 0);
  // Dollars per million tokens times tokens is already millionths of a dollar.
  const flat = (counts.seconds / 60) * (price.perMinute ?? 0) + counts.images * (price.perImage ?? 0) + counts.searches * WEB_SEARCH_USD;
  return Math.round(tokens + flat * 1_000_000);
}

/** One row's worth of a call, ready to add to its hour. */
export interface UsageEntry {
  provider: "openai" | "anthropic";
  model: string;
  feature: string;
  calls: number;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  seconds: number;
  microUsd: number;
  unpricedCalls: number;
}

/**
 * A call as an entry. With no usage block or no price for the model it still
 * counts as a call, marked unpriced, at no cost.
 */
export function usageEntry(input: { provider: "openai" | "anthropic"; model: string | null; feature: string | null | undefined; counts: UsageCounts | null }, table: Record<string, ModelPrice> = priceTable()): UsageEntry {
  const known = knownModel(input.model, table);
  const counts = input.counts ?? NO_USAGE;
  const priced = known !== null && input.counts !== null;
  return {
    provider: input.provider,
    model: known ?? cleanModel(input.model),
    feature: cleanFeature(input.feature),
    calls: 1,
    inputTokens: counts.input + counts.audioInput + counts.cacheWrite5m + counts.cacheWrite1h,
    cachedTokens: counts.cachedInput + counts.cachedAudioInput,
    outputTokens: counts.output + counts.audioOutput,
    seconds: counts.seconds,
    microUsd: priced ? costMicros(counts, table[known]!) : 0,
    unpricedCalls: priced ? 0 : 1,
  };
}

export function entryKey(entry: Pick<UsageEntry, "provider" | "model" | "feature">, hour: Date): string {
  return `${hour.toISOString()}|${entry.provider}|${entry.model}|${entry.feature}`;
}

export function addEntry(into: UsageEntry, more: UsageEntry): UsageEntry {
  into.calls += more.calls;
  into.inputTokens += more.inputTokens;
  into.cachedTokens += more.cachedTokens;
  into.outputTokens += more.outputTokens;
  into.seconds += more.seconds;
  into.microUsd += more.microUsd;
  into.unpricedCalls += more.unpricedCalls;
  return into;
}

/** The start of the UTC hour a moment falls in. */
export function hourBucket(now: Date): Date {
  const hour = new Date(now.getTime());
  hour.setUTCMinutes(0, 0, 0);
  return hour;
}

// ── when to say something ────────────────────────────────────────────────────

function dollars(raw: string | undefined, fallback: number): number {
  const value = Number(raw);
  return raw !== undefined && raw.trim() !== "" && Number.isFinite(value) && value > 0 && value <= 100_000 ? value : fallback;
}

/**
 * The owner's lines: estimated dollars in the last 24 hours and in the last
 * 30 days. A family's ordinary day is well under a dollar, so $5 in a day
 * means something is running that shouldn't be. Both can be changed in
 * Railway without a deploy.
 */
export function alertLimits(env: NodeJS.ProcessEnv = process.env): { dayUsd: number; monthUsd: number } {
  return { dayUsd: dollars(env.AI_ALERT_DAY_USD, 5), monthUsd: dollars(env.AI_ALERT_MONTH_USD, 60) };
}

export interface UsageTotals {
  calls: number;
  microUsd: number;
  unpricedCalls: number;
}

export interface FeatureTotal extends UsageTotals {
  feature: string;
}

const FEATURE_NAMES: Readonly<Record<string, string>> = Object.freeze({
  "ai/chat": "the assistant",
  "kiosk/voice": "wall-screen voice",
  [SPEECH_FEATURE]: "Homie speaking",
  [LIVE_FEATURE]: "live transcription",
  "kiosk/coloring": "coloring pages",
  "home-checks": "home checks",
  "home-check-plans": "home check walk-throughs",
  workouts: "workouts",
  recipes: "recipes",
  "grocery-estimate": "the grocery estimate",
  "grocery-receipt": "receipt photos",
  "calendar-sorting": "calendar sorting",
  "calendar-people": "who each event is for",
  "calendar-ideas": "get-ready ideas",
  [BACKGROUND_FEATURE]: "background jobs",
});

/** A feature in plain words for a person; the stored name when it has none. */
export function featureName(feature: string): string {
  if (FEATURE_NAMES[feature]) return FEATURE_NAMES[feature]!;
  if (feature.startsWith("ai/")) return `kitchen and planning AI (${feature.slice(3).replace(/-/g, " ")})`;
  return feature.replace(/[/-]/g, " ");
}

export function formatUsd(microUsd: number): string {
  const amount = microUsd / 1_000_000;
  return amount >= 100 ? `$${Math.round(amount)}` : `$${amount.toFixed(2)}`;
}

export type UsageAlertKind = "day" | "month";

/** Which lines the totals are over. Day first: it's the one that needs looking at now. */
export function alertsDue(totals: { day: UsageTotals; month: UsageTotals }, limits = alertLimits()): UsageAlertKind[] {
  const due: UsageAlertKind[] = [];
  if (totals.day.microUsd >= limits.dayUsd * 1_000_000) due.push("day");
  if (totals.month.microUsd >= limits.monthUsd * 1_000_000) due.push("month");
  return due;
}

/**
 * How often each kind may come again while it stays over its line: the day
 * alert once per UTC day, the month alert once per week (a 30-day total stays
 * high for weeks).
 */
export function alertPeriod(kind: UsageAlertKind, now: Date): string {
  if (kind === "day") return now.toISOString().slice(0, 10);
  return `w${Math.floor(now.getTime() / (7 * 24 * 60 * 60_000))}`;
}

/** The push's words: amounts and the part of the app, nothing anyone said or typed. */
export function alertWords(kind: UsageAlertKind, totals: UsageTotals, top: FeatureTotal | null, limits = alertLimits()): { title: string; body: string } {
  const most = top && top.microUsd > 0 ? ` Most of it: ${featureName(top.feature)}.` : "";
  if (kind === "day") {
    return {
      title: "AI cost is running high",
      body: `About ${formatUsd(totals.microUsd)} in the last 24 hours (your line is ${formatUsd(limits.dayUsd * 1_000_000)}).${most}`,
    };
  }
  return {
    title: "AI cost this month is high",
    body: `About ${formatUsd(totals.microUsd)} in the last 30 days (your line is ${formatUsd(limits.monthUsd * 1_000_000)}).${most}`,
  };
}
