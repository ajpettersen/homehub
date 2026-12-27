import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createSpeechChecker, type SpeechCheckDeps } from "../src/lib/voiceSpeechCheck";
import {
  TABLET_VOICE,
  isSpeechChoice,
  isSpeechVoice,
  noteCheckedLine,
  noteIssuedLine,
  resetSpeechMemory,
  speechParts,
  wasIssuedLine,
} from "../src/lib/voiceSpeech";

// "Tablet's own voice": the tablet speaks, so the server only says whether a
// line may be said. Nothing it didn't write passes without moderation, and
// moderation failing means silence (lib/voiceSpeechCheck.ts).

function harness(over: Partial<SpeechCheckDeps> = {}) {
  const calls = { moderated: [] as string[], noted: [] as string[], slots: 0 };
  const known = new Set<string>(["Paused."]);
  let slotsLeft = 100;
  const deps: SpeechCheckDeps = {
    alreadyChecked: async (_household, line) => known.has(line),
    flagged: async line => {
      calls.moderated.push(line);
      await new Promise(resolve => setTimeout(resolve, 20));
      return /flagme/.test(line);
    },
    takeSlot: () => {
      calls.slots += 1;
      return slotsLeft-- > 0;
    },
    noteChecked: (_household, line) => {
      calls.noted.push(line);
      known.add(line);
    },
    ...over,
  };
  return { checker: createSpeechChecker(deps), calls, setSlots: (n: number) => { slotsLeft = n; } };
}

// The server's own wording (and anything it issued) needs no call and no slot.
{
  const { checker, calls } = harness();
  assert.deepEqual(await checker.check(1, "Paused."), { ok: true, how: "known" });
  assert.equal(calls.moderated.length, 0);
  assert.equal(calls.slots, 0);
}

// Anything else is moderated once; a pass is remembered, so asking again is free.
{
  const { checker, calls } = harness();
  assert.deepEqual(await checker.check(1, "Holden, take your library book."), { ok: true, how: "moderated" });
  assert.deepEqual(calls.moderated, ["Holden, take your library book."]);
  assert.deepEqual(calls.noted, ["Holden, take your library book."]);
  assert.deepEqual(await checker.check(1, "Holden, take your library book."), { ok: true, how: "known" });
  assert.equal(calls.moderated.length, 1);
}

// /command's check ahead and the screen's ask share one moderation call.
{
  const { checker, calls } = harness();
  checker.checkAhead(1, "Pizza is on Friday.");
  const asked = await checker.check(1, "Pizza is on Friday.");
  assert.equal(asked.ok, true);
  assert.equal(calls.moderated.length, 1, "joined, not asked twice");
}

// Refused, or moderation down: never said. Neither is remembered as checked.
{
  const { checker, calls } = harness();
  assert.deepEqual(await checker.check(1, "please flagme"), { ok: false, status: 422, reason: "flagged" });
  const down = harness({ flagged: async () => { throw new Error("moderation down"); } });
  assert.deepEqual(await down.checker.check(1, "A fine line."), { ok: false, status: 503, reason: "moderation_failed" });
  assert.deepEqual(calls.noted, []);
  assert.deepEqual(down.calls.noted, []);
  // A dependency that throws on the way in (the children's names read) is also a no.
  const broken = harness({ alreadyChecked: async () => { throw new Error("db down"); } });
  assert.equal((await broken.checker.check(1, "Paused.")).ok, false);
}

// Out of slots: refused without a moderation call.
{
  const { checker, calls, setSlots } = harness();
  setSlots(0);
  assert.deepEqual(await checker.check(1, "Something new."), { ok: false, status: 429, reason: "limit" });
  assert.equal(calls.moderated.length, 0);
}

// The line checked is the line the screen says: clipped the same way, and empty is nothing.
{
  const { checker, calls } = harness();
  assert.deepEqual(await checker.check(1, "   "), { ok: false, status: 422, reason: "empty" });
  await checker.check(1, "  Dinner   is tacos.  ");
  assert.deepEqual(calls.moderated, ["Dinner is tacos."]);
}

// Per household: one household's checked line isn't another's.
{
  const seen: Array<[number, string]> = [];
  const { checker } = harness({
    alreadyChecked: async (household, line) => seen.some(([h, l]) => h === household && l === line),
    noteChecked: (household, line) => { seen.push([household, line]); },
  });
  assert.equal((await checker.check(1, "Hello there.")).ok, true);
  assert.deepEqual(await checker.check(1, "Hello there."), { ok: true, how: "known" });
  assert.deepEqual(await checker.check(2, "Hello there."), { ok: true, how: "moderated" });
}

// A line that passed /speak-check is remembered whole, never as its parts: a
// harmless opening must not let a part that wouldn't pass alone skip moderation
// on /speak or /speak-stream (both decide with wasIssuedLine). Lines the server
// wrote itself still mark their parts, since it checked them whole and the
// screen streams them in parts.
{
  resetSpeechMemory();
  const framed = "Here is a friendly reminder for everyone. Some words that would not pass on their own.";
  const [opening, fragment] = speechParts(framed);
  assert.ok(opening && fragment, "the test line splits into two parts");
  noteCheckedLine(1, framed);
  assert.equal(wasIssuedLine(1, framed), true);
  assert.equal(wasIssuedLine(1, fragment), false, "the part is moderated on its own");
  assert.equal(wasIssuedLine(1, opening), false);
  assert.equal(wasIssuedLine(2, framed), false, "per household");
  resetSpeechMemory();
  noteIssuedLine(1, framed);
  assert.equal(wasIssuedLine(1, fragment), true, "the server's own replies keep their parts");
  resetSpeechMemory();

  const route = readFileSync(new URL("../src/routes/kioskSpeech.ts", import.meta.url), "utf8");
  assert.match(route, /noteChecked: noteCheckedLine,/, "the check route remembers only the exact line");
  assert.doesNotMatch(route, /noteIssuedLine/, "nothing in the speech routes marks parts from a screen's line");
  const alreadyChecked = route.slice(route.indexOf("async function alreadyChecked"), route.indexOf("\n}", route.indexOf("async function alreadyChecked")));
  assert.match(alreadyChecked, /wasIssuedLine\(householdId, text\)/);
  for (const path of ['"/kiosk/voice/speak"', '"/kiosk/voice/speak-stream"']) {
    const at = route.indexOf(`router.post(${path}`);
    assert.ok(at >= 0, path);
    assert.match(route.slice(at, route.indexOf("\n});", at)), /checked: (?:role \? false : )?await alreadyChecked\(scope\.householdId, text\)/, `${path} skips moderation only for lines alreadyChecked knows (a pregame show's line, never)`);
  }
}

// The choice is stored where the voice name is: "tablet" or one of the OpenAI voices.
assert.equal(isSpeechChoice(TABLET_VOICE), true);
assert.equal(isSpeechChoice("marin"), true);
assert.equal(isSpeechVoice(TABLET_VOICE), false, "never sent to OpenAI as a voice");
assert.equal(isSpeechChoice("Tablet"), false);
assert.equal(isSpeechChoice(""), false);

// The routes: both behind the home screen's pairing, and nothing about the line logged.
{
  const route = readFileSync(new URL("../src/routes/kioskSpeech.ts", import.meta.url), "utf8");
  assert.match(route, /router\.post\("\/kiosk\/voice\/speak-check", requireKioskPairing,/);
  assert.match(route, /router\.get\("\/kiosk\/voice\/speech", requireKioskPairing,/);
  const checkRoute = route.slice(route.indexOf('"/kiosk/voice/speak-check"'), route.indexOf("/**", route.indexOf('"/kiosk/voice/speak-check"')));
  for (const logged of checkRoute.matchAll(/req\.log\.\w+\(([^)]*)\)/g)) {
    assert.doesNotMatch(logged[1], /\btext\b|\bline\b/, "a speech check logs timing and a reason only");
  }
}

console.log("voice speech check tests passed");
