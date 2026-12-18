import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

process.env.SESSION_SECRET ??= "wake-voices-test-secret-wake-voices-test";
const { WAKE_VOICE_LIMITS, cleanTemplates, openTemplates, sealTemplates, speakerKey, takeVoiceSave } = await import("../src/lib/wakeVoices");

const frame = (v = 1.234) => Array.from({ length: 12 }, (_, i) => v + i / 1000);
const take = (frames = 40) => Array.from({ length: frames }, (_, i) => frame(i % 7 - 3));
const takes = (n = 6, frames = 40) => Array.from({ length: n }, () => take(frames));

test("accepts 4–8 takes of 25–160 frames of 12 numbers, rounded to 2 decimals", () => {
  const clean = cleanTemplates(takes(6));
  assert.ok(clean);
  assert.equal(clean!.length, 6);
  assert.equal(clean![0][0][0], -3);
  assert.equal(clean![0][0][11], -2.99);
  assert.ok(cleanTemplates(takes(WAKE_VOICE_LIMITS.minTakes, WAKE_VOICE_LIMITS.minFrames)));
  assert.ok(cleanTemplates(takes(WAKE_VOICE_LIMITS.maxTakes, WAKE_VOICE_LIMITS.maxFrames)));
});

test("refuses anything else, without trimming or guessing", () => {
  assert.equal(cleanTemplates(takes(3)), null);
  assert.equal(cleanTemplates(takes(9)), null);
  assert.equal(cleanTemplates(takes(6, 24)), null);
  assert.equal(cleanTemplates(takes(6, 161)), null);
  assert.equal(cleanTemplates("[[1]]"), null);
  assert.equal(cleanTemplates(null), null);
  const short = takes(); short[2][5] = frame().slice(0, 11); assert.equal(cleanTemplates(short), null);
  const nan = takes(); nan[1][3][4] = Number.NaN; assert.equal(cleanTemplates(nan), null);
  const big = takes(); big[1][3][4] = 201; assert.equal(cleanTemplates(big), null);
  const text = takes() as unknown[][][]; text[0][0][0] = "1"; assert.equal(cleanTemplates(text), null);
  // Audio would be far bigger than this; a raw clip (one long list of samples) is refused by shape.
  assert.equal(cleanTemplates([Array.from({ length: 16000 }, () => 0.1)]), null);
});

test("sealed at rest, and only opens for its own household", () => {
  const clean = cleanTemplates(takes())!;
  const sealed = sealTemplates(7, clean);
  assert.ok(!sealed.includes("[") && !sealed.includes("2.99"), "no numbers in the clear");
  assert.deepEqual(openTemplates(7, sealed), clean);
  assert.equal(openTemplates(8, sealed), null);
  assert.equal(openTemplates(7, sealed.slice(0, -2) + "xx"), null);
  assert.equal(openTemplates(7, "v1.nope"), null);
});

test("saves are limited per household per hour", () => {
  const start = 1_000_000;
  for (let i = 0; i < WAKE_VOICE_LIMITS.savesPerHour; i++) assert.equal(takeVoiceSave(99, start + i), true);
  assert.equal(takeVoiceSave(99, start + 100), false);
  assert.equal(takeVoiceSave(98, start + 100), true, "another household is unaffected");
  assert.equal(takeVoiceSave(99, start + 61 * 60_000), true, "an hour later it's fine again");
});

test("the routes never log the numbers or the request body, and the screen gets no names or ids", () => {
  const routes = readFileSync(new URL("../src/routes/wakeVoices.ts", import.meta.url), "utf8");
  for (const line of routes.split("\n").filter(l => l.includes("req.log"))) {
    assert.ok(!/templates\b(?!\.length)|req\.body|name|memberId/.test(line.replace(/"[^"]*"/g, "").replace(/\(err as Error\)\?\.name/g, "")), line);
  }
  const lib = readFileSync(new URL("../src/lib/wakeVoices.ts", import.meta.url), "utf8");
  const from = lib.indexOf("export async function wakeVoicesForScreen");
  const screen = lib.slice(from, lib.indexOf("\n}\n", from) + 2);
  assert.ok(screen.length > 100);
  // The member id is read only to make each person's opaque key.
  assert.match(screen, /keys\.push\(speakerKey\(householdId, row\.person, wakeName\)\)/);
  const rest = screen.replace(/wakeName/g, "").replace("speakerKey(householdId, row.person, ", "").replace("person: wakeVoicesTable.familyMemberId", "");
  assert.ok(!/memberId|name:|\bperson\b/.test(rest), "wakeVoicesForScreen returns templates and opaque keys only");
  assert.match(screen, /return \{ voices: voices\.slice\(0, WAKE_VOICE_LIMITS\.people\), keys: keys\.slice\(0, WAKE_VOICE_LIMITS\.people\) \}/);
  const kiosk = readFileSync(new URL("../src/routes/kioskWake.ts", import.meta.url), "utf8");
  assert.match(kiosk, /voices,/);
  assert.match(kiosk, /voiceKeys,/);
  assert.ok(!/listWakeVoices|memberId|taughtSpeakerKeys|speakerKey\(/.test(kiosk));
});

test("speaker keys are opaque, per household, member and wake name", () => {
  const key = speakerKey(7, 42, "Homie");
  assert.match(key, /^[A-Za-z0-9_-]{32}$/, "the shape the tablet accepts");
  assert.equal(speakerKey(7, 42, " homie "), key, "the wake name's case and spacing don't matter");
  assert.notEqual(speakerKey(8, 42, "Homie"), key, "another household");
  assert.notEqual(speakerKey(7, 43, "Homie"), key, "another person");
  assert.notEqual(speakerKey(7, 42, "Hey Homie"), key, "another wake name");
});
