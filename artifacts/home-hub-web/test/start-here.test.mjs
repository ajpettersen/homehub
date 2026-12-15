// "Start here" steps (src/lib/startHere.ts).
import assert from "node:assert/strict";
const { ageOn, freeColor, nextStep, openingStep, stepState } = await import("../src/lib/startHere.ts");

const empty = { homes: 0, kids: [], calendars: 0, screens: 0 };
assert.equal(openingStep(null, empty), "home");
assert.equal(openingStep("wall", empty), "wall", "asked-for step wins");
assert.equal(openingStep("nonsense", { ...empty, homes: 1 }), "kids");
assert.equal(stepState("kids", { ...empty, kids: [{ birthDate: "2015-03-01" }, { birthDate: null }] }), "todo", "a kid without an age");
assert.equal(stepState("kids", { ...empty, kids: [{ birthDate: "2015-03-01" }] }), "done");
assert.equal(stepState("calendars", { ...empty, calendars: null }), "unknown");
assert.equal(openingStep(null, { homes: 1, kids: [{ birthDate: "2015-01-01" }], calendars: null, screens: null }), "home", "nothing to do: the first step");
assert.equal(openingStep(null, { homes: 1, kids: [{ birthDate: "2015-01-01" }], calendars: null, screens: 0 }), "wall", "unknown steps are passed over");
assert.equal(nextStep("home"), "kids");
assert.equal(nextStep("wall"), null);

assert.equal(ageOn("2015-12-16", "2026-12-15"), 10, "the day before the birthday");
assert.equal(ageOn("2015-12-15", "2026-12-15"), 11);
assert.equal(ageOn("", "2026-12-15"), null);
assert.equal(ageOn("2030-01-01", "2026-12-15"), null, "not born yet");

assert.equal(freeColor(["#AA0000", "#00AA00"], ["#aa0000"]), "#00AA00");
assert.equal(freeColor(["#AA0000"], ["#AA0000"]), "#AA0000", "all taken: the first");
console.log("start here: ok");
