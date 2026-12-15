// Guided cooking's timer names (src/components/kiosk/cookingTimerLabel.ts): what's happening first.
import assert from "node:assert/strict";
import { COOKING_LABEL_MAX, cookingTimerLabel, stepAction } from "../src/components/kiosk/cookingTimerLabel.ts";

assert.equal(stepAction("Bake uncovered for 40 minutes, until the tots are golden."), "Bake uncovered");
assert.equal(stepAction("Spread the tots on top, then bake for about 40 minutes."), "Bake");
assert.equal(stepAction("Simmer 10 minutes."), "Simmer");
assert.equal(stepAction("Let the dough rest 1 hour."), "Let the dough rest");
assert.equal(stepAction("Brown the beef. Add the soup and simmer 3-4 minutes."), "Simmer");
assert.equal(stepAction("40 minutes in the oven."), "Oven");
assert.equal(stepAction("Boil the pasta for 8 to 10 minutes"), "Boil the pasta");
assert.equal(stepAction(""), null);

assert.equal(cookingTimerLabel("Tater tot hotdish", "Bake uncovered for 40 minutes, until golden.", 5), "Bake uncovered · Tater tot hotdish");
assert.equal(cookingTimerLabel("Tater tot hotdish", "40 minutes.", 5), "Tater tot hotdish, step 5", "nothing to go on");
assert.equal(cookingTimerLabel("", "Simmer 10 minutes.", 2), "Simmer");
const long = cookingTimerLabel("Grandma's famous slow cooker chicken and wild rice soup", "Cook on low for 6 hours.", 3);
assert.ok(long.length <= COOKING_LABEL_MAX, long);
assert.ok(long.startsWith("Cook on low · "), long);
assert.ok(!/\s$/.test(long) && !long.endsWith("·"), "cut at a word");

console.log("kiosk cooking label: ok");
