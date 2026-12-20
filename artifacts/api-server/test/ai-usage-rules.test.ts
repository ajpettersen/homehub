// AI usage and cost: the rules (lib/aiUsageRules.ts) and the request scope
// (lib/aiUsageScope.ts). No database, no network.
// Run: pnpm --filter @workspace/api-server run test:ai-usage-rules
import assert from "node:assert/strict";
import fs from "node:fs";
import v8 from "node:v8";
import vm from "node:vm";
import { AsyncLocalStorage } from "node:async_hooks";
import { EventEmitter } from "node:events";
import path from "node:path";
import {
  addEntry, alertLimits, alertPeriod, alertsDue, alertWords, anthropicCounts, cleanFeature, cleanModel, costMicros,
  entryKey, featureForPath, featureName, formatUsd, hourBucket, knownModel, LIST_PRICES, NO_USAGE, openAiCounts,
  pricesFromEnv, priceTable, secondsFromClip, usageEntry, WEB_SEARCH_USD,
} from "../src/lib/aiUsageRules";
import { aiUsageScope, currentAiFeature, routePattern, withAiFeature } from "../src/lib/aiUsageScope";
import { aiUsageAlert, planParentAlerts, DEFAULT_PARENT_ALERT_PREFS, type Device } from "../src/lib/parentAlertRules";

// ── which part of the app ────────────────────────────────────────────────────
assert.equal(featureForPath("/ai/chat"), "ai/chat");
assert.equal(featureForPath("/api/ai/meal-from-photo?x=1"), "ai/meal-from-photo");
assert.equal(featureForPath("/kiosk/voice/command"), "kiosk/voice");
assert.equal(featureForPath("/kiosk/coloring"), "kiosk/coloring");
assert.equal(featureForPath("/workouts/12/coach"), "workouts");
assert.equal(featureForPath("/home-checks/41/review"), "home-checks");
assert.equal(featureForPath("/recipes/9f8e7d6c5b4a39281706f5e4d3c2b1a0/short-steps"), "recipes");
assert.equal(featureForPath("/"), "other");
assert.equal(featureForPath("/Some Thing/else"), "other");
// Route patterns, which is what it's given: parameters never become part of a name.
assert.equal(featureForPath("/workouts/:id/coach"), "workouts");
assert.equal(featureForPath("/kiosk/:slug/x"), "kiosk/x", "the next word written in the code, never the parameter");
assert.equal(featureForPath("/ai/:kind"), "ai");
assert.equal(featureForPath("/:anything/at/all"), "at");
assert.equal(featureForPath("/*splat"), "other");
assert.equal(featureForPath("/ai/<script>"), "ai", "an odd second part is dropped");
assert.equal(cleanFeature("kiosk/voice"), "kiosk/voice");
assert.equal(cleanFeature("Milk and eggs"), "other");
assert.equal(cleanFeature(null), "other");
assert.equal(cleanModel("GPT-5.6-Luna"), "gpt-5.6-luna");
assert.equal(cleanModel("a model; drop table"), "unknown");

// The scope follows awaits and nests; outside it, a call is "background".
assert.equal(currentAiFeature(), "background");
await withAiFeature("ai/chat", async () => {
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(currentAiFeature(), "ai/chat");
  await withAiFeature("calendar-sorting", async () => {
    await Promise.resolve();
    assert.equal(currentAiFeature(), "calendar-sorting");
  });
  assert.equal(currentAiFeature(), "ai/chat");
});
assert.equal(currentAiFeature(), "background");

// A request is named from the route that matched, never from the address asked for.
type FakeRequest = Parameters<typeof aiUsageScope>[0];
const inRequest = async (req: object, work: (res: EventEmitter) => void | Promise<void>) => {
  const res = new EventEmitter();
  await new Promise<void>((resolve, reject) => {
    aiUsageScope(req as FakeRequest, res as unknown as Parameters<typeof aiUsageScope>[1], () => { Promise.resolve(work(res)).then(resolve, reject); });
  });
};
const request: { baseUrl: string; path: string; route?: { path: unknown } } = { baseUrl: "", path: "/kiosk/holden-hates-broccoli/x" };
await inRequest(request, async () => {
  assert.equal(currentAiFeature(), "other", "before a route matched");
  request.route = { path: "/kiosk/:slug/x" };
  await Promise.resolve();
  assert.equal(currentAiFeature(), "kiosk/x", "a typed path segment is never the name");
  request.route = { path: "/ai/chat" };
  assert.equal(currentAiFeature(), "kiosk/x", "worked out once per request");
});
await inRequest({ baseUrl: "", path: "/kiosk/voice/command", route: { path: "/kiosk/voice/command" } }, () => {
  assert.equal(currentAiFeature(), "kiosk/voice");
});
await inRequest({ baseUrl: "/Typed-Prefix", path: "/41/review", route: { path: "/home-checks/:id/review" } }, () => {
  assert.equal(currentAiFeature(), "home-checks", "the prefix as typed is never read");
});
// Once the response is done the request is let go (a timer or connection made during it keeps the scope alive),
// and work still running for it keeps its name.
let held: WeakRef<object> | null = null;
let afterClose: () => string = () => "";
await inRequest((() => { const req = { path: "/ai/chat", route: { path: "/ai/chat" }, body: { password: "x".repeat(64) } }; held = new WeakRef(req); return req; })(), res => {
  afterClose = AsyncLocalStorage.bind(() => currentAiFeature());
  res.emit("close");
});
assert.equal(afterClose(), "ai/chat", "settled when the response closed, without having been asked before");
v8.setFlagsFromString("--expose-gc");
const collect = vm.runInNewContext("gc") as () => void;
for (let tries = 0; tries < 5 && (held as WeakRef<object> | null)?.deref(); tries += 1) {
  await new Promise(resolve => setTimeout(resolve, 10));
  collect();
}
assert.equal((held as WeakRef<object> | null)?.deref(), undefined, "the request isn't kept by its scope");
let neverMatched: () => string = () => "";
await inRequest({ path: "/nothing/here" }, res => { neverMatched = AsyncLocalStorage.bind(() => currentAiFeature()); res.emit("close"); });
assert.equal(neverMatched(), "other");
await inRequest({ baseUrl: "", path: "/x", route: { path: /regex/ } }, () => {
  assert.equal(currentAiFeature(), "other", "only a written-out pattern is read");
});
assert.equal(routePattern({ route: undefined } as never), null);

// ── what was used ────────────────────────────────────────────────────────────
// Chat completions: cached input is inside prompt_tokens.
assert.deepEqual(openAiCounts({ endpoint: "chat", usage: { prompt_tokens: 1000, completion_tokens: 200, prompt_tokens_details: { cached_tokens: 400 } } }),
  { ...NO_USAGE, input: 600, cachedInput: 400, output: 200 });
// Responses API, with two web searches.
assert.deepEqual(openAiCounts({ endpoint: "responses", usage: { input_tokens: 5000, output_tokens: 300, input_tokens_details: { cached_tokens: 4000 } }, webSearches: 2 }),
  { ...NO_USAGE, input: 1000, cachedInput: 4000, output: 300, searches: 2 });
// No usage block: null, so the call is kept as unpriced, never as free.
assert.equal(openAiCounts({ endpoint: "chat", usage: null }), null);
// Realtime: text and audio apart, cached taken out of each.
assert.deepEqual(openAiCounts({ endpoint: "realtime", usage: {
  input_tokens: 700, output_tokens: 260,
  input_token_details: { text_tokens: 600, audio_tokens: 100, cached_tokens: 520, cached_tokens_details: { text_tokens: 500, audio_tokens: 20 } },
  output_token_details: { text_tokens: 60, audio_tokens: 200 },
} }), { ...NO_USAGE, input: 100, cachedInput: 500, audioInput: 80, cachedAudioInput: 20, output: 60, audioOutput: 200 });
// Transcription: OpenAI's seconds when it gives them, else from the clip's size.
assert.equal(openAiCounts({ endpoint: "transcription", usage: { type: "duration", seconds: 7 } })!.seconds, 7);
assert.equal(openAiCounts({ endpoint: "transcription", usage: { type: "tokens", input_tokens: 90 }, audioBytes: 18_000, audioType: "audio/ogg" })!.seconds, 6);
assert.equal(secondsFromClip(160_000, "audio/wav"), 5);
assert.equal(secondsFromClip(undefined, null), 6);
assert.equal(secondsFromClip(10_000_000, "audio/ogg"), 60, "capped");
assert.equal(openAiCounts({ endpoint: "live-transcription", usage: null, seconds: 9 })!.seconds, 9);
assert.equal(openAiCounts({ endpoint: "image", usage: null })!.images, 1);
assert.equal(openAiCounts({ endpoint: "image", usage: null, images: 3 })!.images, 3);
// Garbage in a usage block counts as nothing, never NaN or a negative.
assert.deepEqual(openAiCounts({ endpoint: "chat", usage: { prompt_tokens: "lots", completion_tokens: -5, prompt_tokens_details: { cached_tokens: 99 } } }), { ...NO_USAGE, cachedInput: 99 });

// Anthropic: input leaves out cache reads and writes; writes split by how long they're kept.
assert.deepEqual(anthropicCounts({ input_tokens: 40, output_tokens: 120, cache_read_input_tokens: 5500, cache_creation_input_tokens: 300, cache_creation: { ephemeral_5m_input_tokens: 100, ephemeral_1h_input_tokens: 200 } }),
  { ...NO_USAGE, input: 40, cachedInput: 5500, cacheWrite5m: 100, cacheWrite1h: 200, output: 120 });
assert.deepEqual(anthropicCounts({ input_tokens: 10, output_tokens: 1, cache_creation_input_tokens: 50 }), { ...NO_USAGE, input: 10, cacheWrite5m: 50, output: 1 });
assert.equal(anthropicCounts(null), null);

// ── what it costs ────────────────────────────────────────────────────────────
const table = priceTable({});
assert.equal(knownModel("gpt-5.6-luna", table), "gpt-5.6-luna");
assert.equal(knownModel("gpt-5.6-luna-2026-07-30", table), "gpt-5.6-luna", "a dated name is the same model");
assert.equal(knownModel("claude-haiku-5-5-20261001", table), "claude-haiku-5-5");
assert.equal(knownModel("gpt-image-1-mini", table), "gpt-image-1-mini", "never priced as gpt-image-1");
assert.equal(knownModel("gpt-image-1-large", table), null);
assert.equal(knownModel("gpt-9", table), null);
assert.equal(knownModel(null, table), null);
// A million input and a million output tokens at $0.20 / $1.20.
assert.equal(costMicros({ ...NO_USAGE, input: 1_000_000, output: 1_000_000 }, LIST_PRICES["gpt-5.6-luna"]!), 1_400_000);
// A voice round on Haiku: 40 in, 5,500 read from cache, 120 out.
assert.equal(costMicros({ ...NO_USAGE, input: 40, cachedInput: 5500, output: 120 }, LIST_PRICES["claude-haiku-5-5"]!), Math.round(40 * 0.1 + 5500 * 0.01 + 120 * 0.5));
// An hour-long cache write costs twice input.
assert.equal(costMicros({ ...NO_USAGE, cacheWrite1h: 1_000_000 }, LIST_PRICES["claude-opus-5-5"]!), 8_000_000);
// A minute of transcription, a coloring page, two web searches.
assert.equal(costMicros({ ...NO_USAGE, seconds: 60 }, LIST_PRICES["gpt-transcribe"]!), 4500);
assert.equal(costMicros({ ...NO_USAGE, images: 1 }, LIST_PRICES["gpt-image-1-mini"]!), 15_000);
assert.equal(costMicros({ ...NO_USAGE, searches: 2 }, LIST_PRICES["gpt-6.1-terra"]!), 2 * WEB_SEARCH_USD * 1_000_000);
// Speech: audio out is the dear part.
assert.equal(costMicros({ ...NO_USAGE, audioOutput: 1000, output: 100 }, LIST_PRICES["gpt-realtime-2.1-mini"]!), 1000 * 20 + 100 * 2.4);

// Prices from Railway: strict.
assert.deepEqual(pricesFromEnv('{"gpt-9":{"input":3,"output":12,"nonsense":5},"Bad Name":{"input":1},"gpt-x":{"input":-1,"output":"7"}}'), { "gpt-9": { input: 3, output: 12 } }, "an entry with no usable number isn't a price of $0");
assert.equal(knownModel("gpt-x", priceTable({ AI_PRICES_JSON: '{"gpt-x":{"input":-1}}' })), null);
// Names every object has are not models with prices.
for (const odd of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
  assert.equal(knownModel(odd, table), null, odd);
  assert.equal(usageEntry({ provider: "openai", model: odd, feature: "ai/chat", counts: { ...NO_USAGE, input: 10 } }, table).unpricedCalls, 1, odd);
}
assert.equal(usageEntry({ provider: "openai", model: "__proto__", feature: "ai/chat", counts: null }, table).model, "unknown");
assert.deepEqual(Object.keys(pricesFromEnv('{"__proto__":{"input":1},"constructor":{"input":1}}')), ["constructor"], "an odd name is only ever its own entry");
assert.deepEqual(pricesFromEnv("not json"), {});
assert.equal(priceTable({ AI_PRICES_JSON: '{"gpt-5.6-luna":{"input":9}}' })["gpt-5.6-luna"]!.input, 9, "an override replaces the built-in price");

// A call as an entry.
const chat = usageEntry({ provider: "openai", model: "gpt-5.6-luna-2026-07-30", feature: "ai/chat", counts: { ...NO_USAGE, input: 1000, cachedInput: 500, output: 100 } }, table);
assert.deepEqual(chat, { provider: "openai", model: "gpt-5.6-luna", feature: "ai/chat", calls: 1, inputTokens: 1000, cachedTokens: 500, outputTokens: 100, seconds: 0, microUsd: Math.round(1000 * 0.2 + 500 * 0.02 + 100 * 1.2), unpricedCalls: 0 });
// No price for the model: counted, marked, never free.
const unknown = usageEntry({ provider: "openai", model: "gpt-audio", feature: "ai/read-recipe-step", counts: { ...NO_USAGE, input: 10 } }, table);
assert.equal(unknown.unpricedCalls, 1);
assert.equal(unknown.microUsd, 0);
assert.equal(unknown.model, "gpt-audio");
// No usage block: the same.
assert.equal(usageEntry({ provider: "openai", model: "gpt-5.6-luna", feature: "ai/chat", counts: null }, table).unpricedCalls, 1);
assert.equal(usageEntry({ provider: "anthropic", model: null, feature: "What's for dinner?", counts: null }, table).feature, "other");
const sum = addEntry({ ...chat }, chat);
assert.equal(sum.calls, 2);
assert.equal(sum.microUsd, chat.microUsd * 2);
const hour = hourBucket(new Date("2026-12-20T15:42:10Z"));
assert.equal(hour.toISOString(), "2026-12-20T15:00:00.000Z");
assert.equal(entryKey(chat, hour), "2026-12-20T15:00:00.000Z|openai|gpt-5.6-luna|ai/chat");

// ── when to say something ────────────────────────────────────────────────────
assert.deepEqual(alertLimits({}), { dayUsd: 5, monthUsd: 60 });
assert.deepEqual(alertLimits({ AI_ALERT_DAY_USD: "2.5", AI_ALERT_MONTH_USD: "junk" }), { dayUsd: 2.5, monthUsd: 60 });
assert.deepEqual(alertLimits({ AI_ALERT_DAY_USD: "0", AI_ALERT_MONTH_USD: "" }), { dayUsd: 5, monthUsd: 60 }, "zero or empty never switches the alert to always-on");
const limits = { dayUsd: 5, monthUsd: 60 };
const totals = (microUsd: number) => ({ calls: 10, microUsd, unpricedCalls: 0 });
assert.deepEqual(alertsDue({ day: totals(4_990_000), month: totals(59_000_000) }, limits), []);
assert.deepEqual(alertsDue({ day: totals(5_000_000), month: totals(59_000_000) }, limits), ["day"]);
assert.deepEqual(alertsDue({ day: totals(100_000), month: totals(61_000_000) }, limits), ["month"]);
assert.deepEqual(alertsDue({ day: totals(9_000_000), month: totals(61_000_000) }, limits), ["day", "month"]);
assert.equal(alertPeriod("day", new Date("2026-12-20T23:59:00Z")), "2026-12-20");
assert.notEqual(alertPeriod("day", new Date("2026-12-21T00:01:00Z")), "2026-12-20");
assert.equal(alertPeriod("month", new Date("2026-12-20T00:00:00Z")), alertPeriod("month", new Date("2026-12-22T00:00:00Z")), "the month alert comes at most weekly");
assert.equal(formatUsd(6_404_000), "$6.40");
assert.equal(formatUsd(123_400_000), "$123");
const words = alertWords("day", totals(6_404_000), { feature: "kiosk/voice", ...totals(5_000_000) }, limits);
assert.equal(words.title, "AI cost is running high");
assert.equal(words.body, "About $6.40 in the last 24 hours (your line is $5.00). Most of it: wall-screen voice.");
assert.equal(alertWords("month", totals(61_000_000), null, limits).body, "About $61.00 in the last 30 days (your line is $60.00).");
assert.equal(featureName("ai/chat"), "the assistant");
assert.equal(featureName("ai/meal-plan"), "kitchen and planning AI (meal plan)");
assert.equal(featureName("something-new"), "something new");

// ── who hears: household admins only ─────────────────────────────────────────
const alert = aiUsageAlert({ householdId: 7, kind: "day", period: "2026-12-20", ...words });
assert.equal(alert.key, "ai-usage:day:2026-12-20");
assert.equal(alert.url, "/settings?section=ai-usage");
assert.equal(alert.adminsOnly, true);
assert.ok(!alert.ignoresQuiet, "it waits out quiet hours");
const device = (subscriptionId: number, more: Partial<Device>): Device => ({ subscriptionId, householdId: 7, memberId: subscriptionId, prefs: { ...DEFAULT_PARENT_ALERT_PREFS }, quiet: false, ...more });
const plan = (devices: Device[], sent = new Set<string>()) => planParentAlerts({
  alerts: [alert], kidAsks: { grocery: [], reward: [], money: [] }, calendarIdeas: [], zones: new Map(), devices, sent, lastKidsPush: new Map(), now: Date.parse("2026-12-20T18:00:00Z"),
}).map(item => item.device.subscriptionId);
assert.deepEqual(plan([device(1, { admin: true }), device(2, { admin: false }), device(3, {})]), [1], "a parent who isn't an admin never gets the bill");
assert.deepEqual(plan([device(1, { admin: true, householdId: 8 })]), [], "nor an admin of another household");
assert.deepEqual(plan([device(1, { admin: true, prefs: { ...DEFAULT_PARENT_ALERT_PREFS, aiUsage: false } })]), [], "switched off");
assert.deepEqual(plan([device(1, { admin: true, quiet: true })]), [], "quiet hours hold it");
assert.deepEqual(plan([device(1, { admin: true })], new Set(["parent:ai-usage:day:2026-12-20:web:1"])), [], "once per day");

// ── nothing paid goes uncounted ──────────────────────────────────────────────
// Every OpenAI client is built with the counting fetch, and every file that
// calls Anthropic reports what the answer used. A new client or call site
// that forgets fails here.
const sources: Array<{ file: string; text: string }> = [];
const walk = (dir: string) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (entry.name.endsWith(".ts")) sources.push({ file: full, text: fs.readFileSync(full, "utf8") });
  }
};
walk(path.resolve("src"));
walk(path.resolve("../../lib/integrations-openai-ai-server/src"));
const countOf = (text: string, piece: string) => text.split(piece).length - 1;
let clients = 0;
let anthropicFiles = 0;
for (const { file, text } of sources) {
  const built = countOf(text, "new OpenAI(");
  clients += built;
  assert.equal(countOf(text, "fetch: countingFetch()"), built, `${file}: every OpenAI client needs fetch: countingFetch()`);
  if (/\bmessages\.(?:create|stream)\b/.test(text)) {
    anthropicFiles += 1;
    assert.ok(text.includes("reportAnthropicUsage("), `${file}: an Anthropic call site must report its usage`);
  }
  if (text.includes("response.done") && file.includes("integrations-openai-ai-server")) {
    assert.ok(text.includes("reportOpenAiUsage("), `${file}: the Realtime socket must report its usage`);
  }
}
assert.equal(clients, 3, "the shared client, plus the picture and audio helpers' own");
assert.equal(anthropicFiles, 2, "the voice brain and the home check");
assert.ok(sources.find(source => source.file.endsWith("liveTranscribe.ts"))!.text.includes("reportLiveTranscription("));

console.log("ai-usage-rules: all checks passed");
