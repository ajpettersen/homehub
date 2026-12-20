// Settings → Advanced → AI usage and cost: how the numbers are worded (src/lib/aiUsageView.ts).
import assert from "node:assert/strict";
const { usd, limitUsd, calls, towardLimit, overLimit, rowName, shownFeatures, providerName } = await import("../src/lib/aiUsageView.ts");

assert.equal(usd(0), "$0.00");
assert.equal(usd(1200), "less than 1¢", "something small is never shown as nothing");
assert.equal(usd(5000), "$0.01");
assert.equal(usd(4_245_000), "$4.25");
assert.equal(usd(99_994_000), "$99.99");
assert.equal(usd(1_234_500_000), "$1,235");
assert.equal(usd(-5), "$0.00");
assert.equal(limitUsd(5), "$5");
assert.equal(limitUsd(2.5), "$2.50");
assert.equal(limitUsd(1500), "$1,500");
assert.equal(calls(1), "1 call");
assert.equal(calls(12345), "12,345 calls");
assert.equal(towardLimit(2_500_000, 5), 50);
assert.equal(towardLimit(9_000_000, 5), 100, "never past the end of the bar");
assert.equal(towardLimit(1, 0), 0);
assert.equal(overLimit(5_000_000, 5), true);
assert.equal(overLimit(4_999_999, 5), false);
assert.equal(rowName("the assistant"), "The assistant");
assert.equal(rowName(""), "");
assert.equal(providerName("openai"), "OpenAI");
assert.equal(providerName("anthropic"), "Anthropic");
assert.equal(providerName("other"), "other");
const row = (feature, calls, microUsd) => ({ feature, name: feature, calls, microUsd, unpricedCalls: 0, dayMicroUsd: 0 });
assert.deepEqual(shownFeatures([row("a", 3, 10), row("b", 0, 0), row("c", 1, 0)]).map(item => item.feature), ["a", "c"]);
console.log("ai usage view: ok");
