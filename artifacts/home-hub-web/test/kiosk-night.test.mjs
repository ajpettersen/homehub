// The night clock's hours and what the page tells the wall app about dimming (src/lib/kioskNight.ts).
import assert from "node:assert/strict";
const { NIGHT_CLOCK_FROM_HOUR, NIGHT_CLOCK_UNTIL_HOUR, NIGHT_REPEAT_MS, isNightClockHour, nightDimFrom, nightMessage, shouldSendNight } = await import("../src/lib/kioskNight.ts");

assert.equal(NIGHT_CLOCK_FROM_HOUR, 22);
assert.equal(NIGHT_CLOCK_UNTIL_HOUR, 6);
const at = (hour, minute = 0) => new Date(2026, 11, 15, hour, minute);
assert.equal(isNightClockHour(at(21, 59)), false);
assert.equal(isNightClockHour(at(22, 0)), true);
assert.equal(isNightClockHour(at(0, 0)), true);
assert.equal(isNightClockHour(at(5, 59)), true);
assert.equal(isNightClockHour(at(6, 0)), false);
// Same hours as the app's fallback (NightDim.isNight): hour >= 22 || hour < 6.
for (let hour = 0; hour < 24; hour++) assert.equal(isNightClockHour(at(hour, 30)), hour >= 22 || hour < 6, `hour ${hour}`);

// The summary's setting: an older server (nothing) means on at 8%.
assert.deepEqual(nightDimFrom(undefined), { enabled: true, level: 8 });
assert.deepEqual(nightDimFrom(null), { enabled: true, level: 8 });
assert.deepEqual(nightDimFrom({ enabled: false, level: 15 }), { enabled: false, level: 15 });
assert.deepEqual(nightDimFrom({ enabled: true, level: 0 }), { enabled: true, level: 8 });
assert.deepEqual(nightDimFrom({ enabled: true, level: 31 }), { enabled: true, level: 8 });
assert.deepEqual(nightDimFrom({ enabled: true, level: "3" }), { enabled: true, level: 8 });

// The messages the app's NightDim.parse accepts.
assert.equal(nightMessage({ enabled: true, level: 8 }, true), "night:on:8");
assert.equal(nightMessage({ enabled: true, level: 8 }, false), "night:off:8");
assert.equal(nightMessage({ enabled: false, level: 8 }, true), "night:off:0");
assert.equal(nightMessage({ enabled: false, level: 8 }, false), "night:off:0");
for (const level of [1, 3, 30]) assert.match(nightMessage({ enabled: true, level }, true), /^night:on:([1-9]|[12]\d|30)$/);

// Sent at once on a change or a new channel, otherwise once a minute.
const portA = {}, portB = {};
assert.equal(shouldSendNight("night:off:8", portA, null, 0), true);
const sent = { message: "night:off:8", port: portA, at: 1000 };
assert.equal(shouldSendNight("night:off:8", portA, sent, 1000 + NIGHT_REPEAT_MS - 1), false);
assert.equal(shouldSendNight("night:off:8", portA, sent, 1000 + NIGHT_REPEAT_MS), true);
assert.equal(shouldSendNight("night:on:8", portA, sent, 1001), true);
assert.equal(shouldSendNight("night:off:8", portB, sent, 1001), true);
// Repeated well inside the app's 3-minute quiet window.
assert.ok(NIGHT_REPEAT_MS + 10_000 < 3 * 60_000);

console.log("kiosk night tests passed");
