// Splitting To split money among Spend, Invest and Give (src/lib/moneySplit.ts).
import assert from "node:assert/strict";
import {
  NO_SPLIT, dailyRate, dollars, dollarsExact, fillRest, giveComingLine, giveDoneLine, investNote, leftToSplit, matchOf, openDate, opensAfter,
  splitTotal, stepAmount, stepSplit, thirtyDayPercent,
} from "../src/lib/moneySplit.ts";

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

// Invest: a rate a day, and what it comes to over 30 days (compounding).
assert.equal(thirtyDayPercent(0.75), 25, "0.75% a day is about 25% every 30 days");
assert.equal(thirtyDayPercent(0.32), 10);
assert.equal(thirtyDayPercent(2), 81);
assert.equal(thirtyDayPercent(0), 0);
assert.equal(thirtyDayPercent(Number.NaN), null);
assert.equal(dailyRate(0.75), "0.75% a day");
assert.equal(dailyRate(0.5), "0.5% a day");
assert.equal(dailyRate(1), "1% a day");

// When locked money opens, by weekday (noon UTC, so every US zone agrees).
assert.equal(openDate("2027-01-15T18:00:00Z"), "Fri, Jan 15");
assert.equal(opensAfter(30, new Date("2026-12-16T18:00:00Z")).toISOString(), "2027-01-15T18:00:00.000Z");
const next = { at: "2027-01-15T18:00:00Z", cents: 500 };
assert.deepEqual(investNote({ unlocked: 0, nextUnlock: next }, 0.75), { full: "$5.00 opens Fri, Jan 15", short: "$5 opens Jan 15" }, "always says when the next money opens");
assert.equal(investNote({ unlocked: 300, nextUnlock: next }, 0.75).full, "$3 ready · $5.00 opens Fri, Jan 15");
assert.deepEqual(investNote({ unlocked: 300, nextUnlock: null }, 0.75), { full: "$3 ready", short: "$3 ready" }, "once it's open: ready");
assert.equal(investNote({ unlocked: 0, nextUnlock: null }, 0.75).full, "Grows 0.75% a day");

// Give looks doubled the moment money goes in (the match waits out the Undo).
assert.equal(giveComingLine({ put: 125, match: 125 }), "$1.25 + $1.25 from Mom & Dad");
assert.equal(giveComingLine({ put: 125, match: 62 }), "$1.25 + $0.62 from Mom & Dad");
assert.equal(giveComingLine(null), null);
assert.equal(giveComingLine({ put: 125, match: 0 }), null, "no match, nothing coming");
assert.equal(giveDoneLine(125, 125, 100), "Mom & Dad doubled it! $1.25 + $1.25 in Give.");
assert.equal(giveDoneLine(125, 62, 50), "$1.25 + $0.62 from Mom & Dad in Give.");
assert.equal(giveDoneLine(0, 0, 100), "", "no Give, no line");
assert.equal(giveDoneLine(125, 0, 0), "", "no match, no line");

console.log("money split: ok");
