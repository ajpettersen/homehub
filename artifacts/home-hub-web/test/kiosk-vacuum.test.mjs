// The vacuum's pop-up and pill on the kitchen wall screen (lib/kioskPopups.ts,
// components/kiosk/useKioskVacuum.ts, KioskVacuumCard.tsx, the Kiosk.tsx wiring).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const { vacuumPopups, vacuumPill, vacuumSentence, vacuumPopupKey, popupOrder, popupMemoryAfter, popupShowing, POPUP_SHOW_MS } = await import("../src/lib/kioskPopups.ts");
const { readVacuumAnswer, withHold, afterAction, sendKioskVacuum, VACUUM_IDLE_POLL_MS, VACUUM_GOING_POLL_MS, VACUUM_NUDGE_MS, VACUUM_KEEP_MS, VACUUM_HOLD_MS } = await import("../src/components/kiosk/useKioskVacuum.ts");

const KEY = "AbCdEfGhIjKlMnOpQrStUv";
const v = (over = {}) => ({ key: KEY, name: null, phase: "cleaning", battery: 80, rooms: [], help: null, can: ["pause", "home"], ...over });

// ── the words ────────────────────────────────────────────────────────────────
assert.equal(vacuumSentence(v()), "The vacuum is cleaning");
assert.equal(vacuumSentence(v({ rooms: ["Kitchen", "Hallway"] })), "The vacuum is cleaning the Kitchen and Hallway");
assert.equal(vacuumSentence(v({ rooms: ["Kitchen", "Hallway", "Office"] })), "The vacuum is cleaning the Kitchen, Hallway and Office");
assert.equal(vacuumSentence(v({ name: "Rosie", phase: "paused" })), "Rosie is paused");
assert.equal(vacuumSentence(v({ phase: "returning" })), "The vacuum is going back to the dock");
assert.equal(vacuumSentence(v({ phase: "washing" })), "The vacuum is washing its mop");
assert.equal(vacuumSentence(v({ phase: "emptying" })), "The vacuum is emptying its bin");
assert.equal(vacuumSentence(v({ phase: "charging" })), "The vacuum is charging to finish the clean");
assert.equal(vacuumSentence(v({ phase: "stuck" })), "The vacuum needs help");

const [cleaning] = vacuumPopups({ vacuums: [v({ rooms: ["Kitchen"] })] });
assert.deepEqual(cleaning, { key: `vacuum:${KEY}`, kind: "vacuum", tone: "primary", title: "The vacuum is cleaning the Kitchen", detail: "Battery 80%", vacuumKey: KEY });
assert.equal(cleaning.speak, undefined, "a chime only: nothing said (room names are Roborock's)");
assert.equal(vacuumPopups({ vacuums: [v({ battery: null })] })[0].detail, undefined);
const [stuck] = vacuumPopups({ vacuums: [v({ phase: "stuck", help: "its main brush is jammed", battery: 41, can: ["home"] })] });
assert.deepEqual(stuck, { key: `vacuum:${KEY}:help`, kind: "vacuum", tone: "amber", title: "The vacuum needs help", detail: "Its main brush is jammed · Battery 41%", vacuumKey: KEY }, "needs help: its own pop-up, what's wrong in words, no code");
assert.equal(vacuumPopups({ vacuums: [v({ phase: "stuck", help: null, battery: null })] })[0].detail, "It needs a hand");
assert.deepEqual(vacuumPopups(null), []);
assert.deepEqual(vacuumPopups({ vacuums: [] }), [], "docked or done: nothing (the pop-up goes at once)");

// Paused and back to cleaning are the same pop-up (no second chime); needing help is a new one.
assert.equal(vacuumPopupKey(v({ phase: "paused" })), vacuumPopupKey(v()));
assert.equal(vacuumPopupKey(v({ phase: "returning" })), vacuumPopupKey(v()));
assert.notEqual(vacuumPopupKey(v({ phase: "stuck" })), vacuumPopupKey(v()));
{
  const t0 = Date.UTC(2026, 11, 24, 15);
  let memory = popupMemoryAfter({}, vacuumPopups({ vacuums: [v()] }), t0) ?? {};
  memory[`vacuum:${KEY}`].said = true;
  memory = popupMemoryAfter(memory, vacuumPopups({ vacuums: [v({ phase: "paused", can: ["resume", "home"] })] }), t0 + 60_000) ?? memory;
  assert.equal(memory[`vacuum:${KEY}`].said, true, "paused: the same pop-up, already chimed");
  assert.equal(popupShowing(memory[`vacuum:${KEY}`], t0 + POPUP_SHOW_MS + 1), false, "it closes itself after 5 minutes; the pill stays");
}

// Last in line: it never pushes a doorbell, a thermostat alert, leaving, a game, a routine or rain out of the two shown.
const others = [{ key: "rain:1", kind: "rain", tone: "sky", title: "Rain" }, { key: "routine:1", kind: "routine", tone: "primary", title: "Routine" }];
assert.deepEqual(popupOrder([...others, cleaning]).map(item => item.key), ["rain:1", "routine:1", cleaning.key]);
assert.deepEqual(popupOrder([cleaning, { key: "doorbell:x", kind: "doorbell", tone: "amber", title: "Door" }]).map(item => item.key), ["doorbell:x", cleaning.key]);

// The pill.
assert.equal(vacuumPill(null), null);
assert.equal(vacuumPill({ vacuums: [] }), null);
assert.deepEqual(vacuumPill({ vacuums: [v()] }), { key: "pill:vacuum", kind: "vacuum", tone: "primary", text: "Vacuum · cleaning", label: "The vacuum is cleaning", popupKey: `vacuum:${KEY}` });
assert.equal(vacuumPill({ vacuums: [v({ phase: "paused" })] }).text, "Vacuum · paused");
assert.equal(vacuumPill({ vacuums: [v({ phase: "returning" })] }).text, "Vacuum · going home");
const two = vacuumPill({ vacuums: [v({ name: "Rosie" }), v({ key: "ZyXwVuTsRqPoNmLkJiHgFe", name: "Upstairs", phase: "stuck", can: ["home"] })] });
assert.equal(two.text, "Upstairs · needs help +1", "the one that needs help first");
assert.equal(two.tone, "amber");
assert.equal(two.popupKey, "vacuum:ZyXwVuTsRqPoNmLkJiHgFe:help");
assert.deepEqual(vacuumPopups({ vacuums: [v({ name: "Rosie" }), v({ key: "ZyXwVuTsRqPoNmLkJiHgFe", name: "Upstairs", phase: "stuck", can: ["home"] })] }).map(item => item.title), ["Upstairs needs help", "Rosie is cleaning"], "the pop-up that needs help first too");

// ── the server's answer, checked ─────────────────────────────────────────────
assert.equal(readVacuumAnswer(null), null);
assert.equal(readVacuumAnswer({}), null);
assert.deepEqual(readVacuumAnswer({ vacuums: [] }), { vacuums: [] });
assert.deepEqual(readVacuumAnswer({ vacuums: [
  { ...v({ rooms: ["Kitchen", 7, "", "x".repeat(41)], can: ["pause", "start", "home", "rooms"], battery: 80.4 }), duid: "dropped", map: "dropped" },
  { ...v(), key: "../../api/thing" },
  { ...v(), phase: "mapping" },
  { ...v(), battery: 140, name: "  Rosie  ", help: "x".repeat(81) },
] }), { vacuums: [
  { key: KEY, name: null, phase: "cleaning", battery: 80, rooms: ["Kitchen"], help: null, can: ["pause", "home"] },
  { key: KEY, name: "Rosie", phase: "cleaning", battery: null, rooms: [], help: null, can: ["pause", "home"] },
] }, "only the fields the card shows, only pause/resume/home, a key of the right shape");
assert.equal(readVacuumAnswer({ vacuums: Array.from({ length: 9 }, () => v()) }).vacuums.length, 4);

// ── a button's result shows at once, and older answers don't undo it ─────────
assert.deepEqual(afterAction("pause"), { phase: "paused", can: ["resume", "home"] });
assert.deepEqual(afterAction("resume"), { phase: "cleaning", can: ["pause", "home"] });
assert.deepEqual(afterAction("home"), { phase: "returning", can: [] });
const held = { key: KEY, ...afterAction("pause"), until: 10_000 };
assert.equal(withHold({ vacuums: [v()] }, held, 9_000).vacuums[0].phase, "paused", "an older reading still says cleaning: the pause stands");
assert.equal(withHold({ vacuums: [v()] }, held, 10_000).vacuums[0].phase, "cleaning", "after the hold, the vacuum is believed");
assert.deepEqual(withHold({ vacuums: [] }, held, 9_000), { vacuums: [] }, "a vacuum that's gone isn't brought back");
assert.ok(VACUUM_HOLD_MS < VACUUM_NUDGE_MS, "the nudge's fresh reading is believed");

// The pace: gentle, and the nudge lands after the server reads again (8 s after a command).
assert.ok(VACUUM_IDLE_POLL_MS >= 60_000 && VACUUM_GOING_POLL_MS >= 30_000 && VACUUM_GOING_POLL_MS < VACUUM_IDLE_POLL_MS);
assert.ok(VACUUM_NUDGE_MS > 8_000 && VACUUM_NUDGE_MS <= 15_000);
assert.ok(VACUUM_KEEP_MS <= 10 * 60_000);

// Sending: only the three actions, to its own route, the server's own words on a problem.
{
  const sent = [];
  globalThis.fetch = async (url, init) => { sent.push([url, init?.method]); return new Response(JSON.stringify({ ok: true }), { status: 200 }); };
  assert.deepEqual(await sendKioskVacuum(KEY, "pause"), { ok: true });
  assert.deepEqual(sent, [[`/api/kiosk/vacuum/${KEY}/pause`, "POST"]]);
  assert.equal((await sendKioskVacuum(KEY, "start")).ok, false, "no start from the wall");
  assert.equal((await sendKioskVacuum("../x", "home")).ok, false);
  assert.equal(sent.length, 1, "neither was sent");
  globalThis.fetch = async () => new Response(JSON.stringify({ ok: false, error: "The vacuum isn't paused right now." }), { status: 409 });
  assert.deepEqual(await sendKioskVacuum(KEY, "resume"), { ok: false, message: "The vacuum isn't paused right now." });
  globalThis.fetch = async () => { throw new TypeError("offline"); };
  assert.equal((await sendKioskVacuum(KEY, "home")).ok, false);
}

// ── the wiring ───────────────────────────────────────────────────────────────
const read = file => readFileSync(new URL(`../src/${file}`, import.meta.url), "utf8");
const kiosk = read("pages/Kiosk.tsx");
assert.match(kiosk, /useKioskVacuumPoll\(!!readySummary && !inNightClockHours\(now\.getHours\(\)\)\)/, "never asked in the night clock's hours");
assert.match(kiosk, /\.\.\.rainPopups\(readySummary\.weather, now\),\n\s*\.\.\.vacuumPopups\(vacuum\),\n\s*\] : \[\]/, "last, after every other pop-up");
assert.match(kiosk, /onChanged: \(\) => \{ void load\(\); nudgeKioskVacuum\(\); \}/);
assert.ok(kiosk.indexOf("useKioskVacuumPoll(") < kiosk.indexOf('if (state.kind === "loading") return'), "above every early return");
const hook = read("components/kiosk/useKioskVacuum.ts");
assert.match(hook, /document\.visibilityState !== "visible"\) return;/, "never while hidden");
assert.match(hook, /window\.clearTimeout\(nudgeTimer\);\s*nudgeTimer = window\.setTimeout/, "a nudge replaces the last one: one extra ask, never a loop");
assert.doesNotMatch(hook.replace(/\/\/.*$/gm, ""), /\/start\b|"start"|\/rooms\b/, "the wall screen never starts a clean");
const card = read("components/kiosk/KioskVacuumCard.tsx");
assert.match(card, /style=\{\{ height: KIOSK_TAP \}\}/, "48 px buttons");
assert.equal((card.match(/col-start-1 row-start-1 whitespace-nowrap/g) ?? []).length, 2, "Pause and Resume share one spot: one size");
// The gym screen has no vacuum.
for (const file of ["pages/WorkoutScreen.tsx", "components/kiosk/KioskGymScreen.tsx"]) {
  let text = "";
  try { text = read(file); } catch { continue; }
  assert.doesNotMatch(text, /vacuum/i, `${file} has no vacuum`);
}

console.log("kiosk vacuum tests passed");
