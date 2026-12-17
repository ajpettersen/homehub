// Splitting To split money among Spend, Invest and Give (src/lib/moneySplit.ts).
import assert from "node:assert/strict";
import { NO_SPLIT, dollars, dollarsExact, fillRest, leftToSplit, matchOf, splitTotal, stepAmount, stepSplit } from "../src/lib/moneySplit.ts";

const available = 1000;
let split = stepSplit(NO_SPLIT, "invest", 100, available);
assert.deepEqual(split, { spend: 0, invest: 100, give: 0 });
split = stepSplit(split, "invest", -25, available);
assert.equal(split.invest, 75);
assert.equal(stepSplit(split, "give", -100, available).give, 0, "never below zero");
split = stepSplit(split, "spend", 5000, available);
assert.equal(split.spend, 925, "a big step fills what's left");
assert.equal(leftToSplit(split, available), 0);
assert.equal(stepSplit(split, "give", 100, available), split, "nothing left: no change");
split = stepSplit(split, "spend", -500, available);
split = fillRest(split, "give", available);
assert.deepEqual(split, { spend: 425, invest: 75, give: 500 });
assert.equal(splitTotal(split), 1000);
// $10 in, half Invest and half Spend (the owner's example).
assert.deepEqual(fillRest(stepSplit(NO_SPLIT, "invest", 500, available), "spend", available), { spend: 500, invest: 500, give: 0 });

assert.equal(matchOf(500, 100), 500);
assert.equal(matchOf(333, 50), 166);
assert.equal(matchOf(0, 100), 0);

assert.equal(dollars(500), "$5");
assert.equal(dollars(525), "$5.25");
assert.equal(dollars(-150), "-$1.50");
assert.equal(dollarsExact(500), "$5.00");

assert.equal(stepAmount(300, 100, 350), 350);
assert.equal(stepAmount(25, -100, 350), 0);

console.log("money split: ok");
