import assert from "node:assert/strict";
import { wearNowSource } from "../src/lib/kioskNowWear.ts";

const at = hour => new Date(2026, 11, 14, hour, 5);
const ctx = (wear, hour) => ({ summary: { today: "2026-12-14", weather: wear === undefined ? null : { wear } }, now: at(hour), openTab: () => {} });
const today = { line: "Rain jacket and boots — rain by 2 pm", day: "today" };
const tomorrow = { line: "Tomorrow: winter coat, hat and gloves", day: "tomorrow" };

// Mornings: today's advice, split into text and detail, priority 20.
const [line] = wearNowSource(ctx(today, 7));
assert.equal(line.text, "Rain jacket and boots");
assert.equal(line.detail, "rain by 2 pm");
assert.equal(line.priority, 20);
assert.equal(line.key, "wear:today");
// Not at midday, when everyone's dressed.
assert.deepEqual(wearNowSource(ctx(today, 10)), []);
assert.deepEqual(wearNowSource(ctx(today, 13)), []);
// Evenings: tomorrow's, to lay clothes out; no detail when there's no "—".
assert.deepEqual(wearNowSource(ctx(tomorrow, 17)), []);
const [evening] = wearNowSource(ctx(tomorrow, 19));
assert.equal(evening.text, "Tomorrow: winter coat, hat and gloves");
assert.equal("detail" in evening, false);
// Nothing from the server: nothing shown.
assert.deepEqual(wearNowSource(ctx(undefined, 7)), []);
assert.deepEqual(wearNowSource(ctx(null, 7)), []);
assert.deepEqual(wearNowSource({ summary: { today: "2026-12-14" }, now: at(7), openTab: () => {} }), []);

console.log("kiosk now wear tests passed");
