import assert from "node:assert/strict";
import {
  CLIENT_ERROR_MAX_PER_HOUSEHOLD, CLIENT_ERROR_MAX_SERVER_WIDE, CLIENT_ERROR_WINDOW_MS,
  cleanText, parseClientErrorReport, resetClientErrorSlots, takeClientErrorSlot,
} from "../src/lib/kioskClientErrors";

// Control characters (log injection) become spaces; URLs lose query and fragment.
assert.equal(cleanText("a\nb\r\u0000c d\u001b[31m", 100), "a b c d [31m");
assert.equal(cleanText("at https://x.test/assets/a.js?v=1#key=secret:1:2", 200), "at https://x.test/assets/a.js");
assert.equal(cleanText("see http://h/kiosk#key=abc) next", 200), "see http://h/kiosk) next");
assert.equal(cleanText("x".repeat(500), 10), "xxxxxxxxxx");
assert.equal(cleanText("went to /kiosk#key=abc123 then /api/x?token=t", 200), "went to /kiosk then /api/x");
assert.equal(cleanText("bad key=abc123 and Token=xyz&y=1", 200), "bad key=… and Token=…&y=1");
assert.equal(cleanText(42, 10), "");

assert.equal(parseClientErrorReport(null), null);
assert.equal(parseClientErrorReport([]), null);
assert.equal(parseClientErrorReport({ source: "other" }), null);
// The tablet bridge's "never arrived" signal (home-hub-web lib/wallAppBridge.ts).
assert.equal(parseClientErrorReport({ source: "bridge", name: "TabletBridge", message: "No message channel" })?.source, "bridge");

const report = parseClientErrorReport({
  source: "tab",
  tab: "music",
  name: "TypeError\nFAKE LOG LINE",
  message: "Cannot read properties of undefined (reading 'map')".repeat(20),
  stack: Array.from({ length: 30 }, (_, i) => `    at f${i} (https://h/assets/index-abc.js?x=1:${i}:2)`).join("\n"),
  componentStack: "\n    at MusicTab\n    at KioskTabBoundary",
  build: "abc1234",
  viewport: { width: 1472, height: 920 },
  wallApp: true,
  householdNotes: "ignored",
  localStorage: { a: 1 },
});
assert.ok(report);
assert.equal(report.name, "TypeError FAKE LOG LINE");
assert.equal(report.tab, "music");
assert.ok(report.message.length <= 240);
assert.equal(report.stack.length, 8);
assert.ok(report.stack.every(line => !line.includes("?") && line.length <= 160));
assert.deepEqual(report.componentStack, ["at MusicTab", "at KioskTabBoundary"]);
assert.equal(report.build, "abc1234");
assert.deepEqual(report.viewport, { width: 1472, height: 920 });
assert.equal(report.wallApp, true);
assert.deepEqual(Object.keys(report).sort(), ["build", "componentStack", "message", "name", "source", "stack", "tab", "viewport", "wallApp"]);

// Anything odd is dropped, not passed through.
const odd = parseClientErrorReport({ source: "error", tab: "Music\n", build: "a b", viewport: { width: -1, height: 2 }, wallApp: "yes", name: 5 });
assert.ok(odd);
assert.equal(odd.tab, null);
assert.equal(odd.build, null);
assert.equal(odd.viewport, null);
assert.equal(odd.wallApp, false);
assert.equal(odd.name, "Error");

// Caps: per household, then server-wide, reset each hour; dropped ones are counted.
resetClientErrorSlots();
const t = 5_000_000;
for (let i = 0; i < CLIENT_ERROR_MAX_PER_HOUSEHOLD; i++) assert.equal(takeClientErrorSlot(1, t).ok, true);
assert.equal(takeClientErrorSlot(1, t).ok, false);
assert.equal(takeClientErrorSlot(1, t).ok, false);
const other = takeClientErrorSlot(2, t);
assert.deepEqual(other, { ok: true, droppedBefore: 2 });
let id = 100;
while (takeClientErrorSlot(id, t).ok) id += 1;
assert.equal(CLIENT_ERROR_MAX_PER_HOUSEHOLD + 1 + (id - 100), CLIENT_ERROR_MAX_SERVER_WIDE);
assert.equal(takeClientErrorSlot(1, t + CLIENT_ERROR_WINDOW_MS).ok, true);
resetClientErrorSlots();

console.log("kiosk client error tests passed");
