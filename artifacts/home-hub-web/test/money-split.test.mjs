// Splitting To split money among Spend, Invest and Give (src/lib/moneySplit.ts).
import assert from "node:assert/strict";
import {
  NO_SPLIT, dailyRate, dollars, dollarsExact, earnedLine, fillRest, giveComingLine, giveDoneLine, growthShare, investNote, investNoteParts,
  leftToSplit, matchOf, moveAmountAfterSwitch, moveIntro, openDate, opensAfter, spendTaxLine, spendTaxNote, splitTotal, stepAmount, stepSplit, taxPreview, thirtyDayPercent,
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

// Invest's growth, called out.
assert.deepEqual(investNoteParts({ invested: 500, unlocked: 0, nextUnlock: null }, 0.75), { lead: { full: "Growing 0.75% a day", short: "0.75% a day" }, rest: null });
assert.deepEqual(investNoteParts({ invested: 0, unlocked: 0, nextUnlock: null }, 0.75).lead, { full: "Grows 0.75% a day", short: "0.75% a day" }, "empty: an invitation");
assert.deepEqual(investNoteParts({ unlocked: 0, nextUnlock: next }, 0.75).rest, { full: "$5.00 opens Fri, Jan 15", short: "$5 opens Jan 15" }, "the opening still shows");
assert.deepEqual(investNoteParts({ unlocked: 0, nextUnlock: null }, 0), { lead: null, rest: { full: "Locked a while", short: "Locked a while" } });
assert.equal(earnedLine(120), "$1.20 earned");
assert.equal(earnedLine(0), null);
assert.equal(earnedLine(undefined), null);

// The growth tax, as the server works it out.
assert.equal(growthShare(520, 1040, 40), 20);
assert.equal(growthShare(100, 1040, 40), 3, "rounded down");
assert.equal(growthShare(2000, 1040, 40), 40);
const open = [{ cents: 1040, growth: 40, carry: 0 }, { cents: 520, growth: 20, carry: 0 }];
assert.deepEqual(taxPreview(open, 1040, 25), { growth: 40, tax: 10 });
assert.deepEqual(taxPreview(open, 1300, 25), { growth: 50, tax: 12 }, "the second lot's 10 of growth: 2.5 cents, 2 now");
assert.deepEqual(taxPreview(open, 1300, 0), { growth: 50, tax: 0 }, "0% is off");
assert.deepEqual(taxPreview([{ cents: 300, growth: 12, carry: 750_000 }], 75, 25), { growth: 3, tax: 1 }, "with the lot's carried fraction");
assert.deepEqual(taxPreview([], 500, 25), { growth: 0, tax: 0 });
assert.equal(spendTaxLine(1040, { growth: 40, tax: 10 }, 25), "25% tax on the $0.40 it earned: $0.10 · $10.30 lands in Spend · Give is tax-free");
assert.equal(spendTaxLine(1000, { growth: 0, tax: 0 }, 25), "$10 lands in Spend · no tax: it hasn't grown yet");
assert.equal(spendTaxLine(1000, { growth: 40, tax: 0 }, 0), "$10 lands in Spend");
assert.equal(spendTaxLine(0, { growth: 0, tax: 0 }, 25), "");
assert.equal(spendTaxLine(1040, { growth: 40, tax: 10 }, 25, false), "25% tax on the $0.40 it earned: $0.10 · $10.30 lands in Spend", "no Give line where Give can't be picked");

// Spend's note: the yearly tax.
assert.deepEqual(spendTaxNote(500, 120), { full: "Taxes so far: $1.20 · keep it in Spend", short: "Taxes so far: $1.20" });
assert.deepEqual(spendTaxNote(-775, 120), { full: "Owes $7.75 in taxes", short: "Owes $7.75" }, "owing comes first");
assert.equal(spendTaxNote(500, null), null);
assert.equal(spendTaxNote(500, 0), null);

// The app's move dialog: switching between To Spend and To Give.
assert.equal(moveAmountAfterSwitch(null, 1250), "12.50", "opens with all that can move");
assert.equal(moveAmountAfterSwitch(500, 1250), null, "what was typed stays while it can move");
assert.equal(moveAmountAfterSwitch(1250, 1250), null);
assert.equal(moveAmountAfterSwitch(1250, 400), "4.00", "too much for Give: all that's free instead");
assert.equal(moveAmountAfterSwitch(1250, 0), "", "nothing free: no amount that can't move");
assert.equal(moveAmountAfterSwitch(null, 0), "");
assert.equal(moveAmountAfterSwitch(0, 1250), "12.50");
const invest = { unlocked: 1250, askable: 400 };
assert.equal(moveIntro("spend", invest, "Ava"), "$12.50 is unlocked. What stays keeps earning.");
assert.equal(moveIntro("give", invest, "Ava"), "$4.00 is open and not asked for. What stays keeps earning.");
assert.equal(moveIntro("give", { unlocked: 1250, askable: 0 }, "Ava"), "Nothing free to move yet: it's waiting for a parent's OK on Ava's ask.");

console.log("money split: ok");
