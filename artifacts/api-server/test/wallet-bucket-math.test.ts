// The pure rules behind Spend, Invest and Give (lib/walletBucketMath.ts).
import assert from "node:assert/strict";
import {
  BUCKET_DEFAULTS,
  checkSettings,
  checkSplit,
  compound,
  interestFor,
  investView,
  markAt,
  marksDue,
  matchFor,
  parseCents,
  splitTarget,
  starsToConvert,
  takeFromLots,
} from "../src/lib/walletBucketMath";

const DAY = 24 * 60 * 60 * 1000;
const t0 = new Date("2026-12-01T12:00:00Z");
const at = (days: number) => new Date(t0.getTime() + days * DAY);

// Interest: 10% of the amount, rounded down to the cent; compounding.
assert.equal(interestFor(1000, 10), 100);
assert.equal(interestFor(1099, 10), 109);
assert.equal(interestFor(9, 10), 0);
assert.equal(interestFor(-5, 10), 0);
assert.equal(interestFor(1000, 0), 0);
assert.equal(compound(1000, 10, 2), 1210);
assert.equal(compound(10000, 10, 12), 31379, "a year of monthly 10% on $100, cents rounded down each time");

// Marks every 30 days from the deposit.
assert.equal(marksDue(t0, at(29.9)), 0);
assert.equal(marksDue(t0, at(30)), 1);
assert.equal(marksDue(t0, at(61)), 2);
assert.equal(marksDue(t0, at(-1)), 0);
assert.equal(markAt(t0, 2).getTime(), at(60).getTime());

// Match.
assert.equal(matchFor(500, 100), 500);
assert.equal(matchFor(333, 50), 166);
assert.equal(matchFor(500, 0), 0);

// Splits.
assert.deepEqual(checkSplit({ spend: 500, invest: 500 }, 1000), { ok: true, split: { spend: 500, invest: 500, give: 0 }, total: 1000 });
assert.equal(checkSplit({ spend: 500, invest: 501 }, 1000).ok, false);
assert.equal(checkSplit({ spend: -1, invest: 2 }, 1000).ok, false);
assert.equal(checkSplit({ spend: "abc" }, 1000).ok, false);
assert.equal(checkSplit({}, 1000).ok, false);
assert.equal(checkSplit({ give: 25 }, -100).ok, false, "nothing to split when To split is negative");
assert.equal(splitTarget({ spend: 500, invest: 525, give: 0 }), "Spend $5 · Invest $5.25");

assert.equal(parseCents("250"), 250);
assert.equal(parseCents(0), null);
assert.equal(parseCents(1.5), null);
assert.equal(parseCents(true), null);
assert.equal(parseCents(""), null);

// Lots: what's unlocked, what unlocks next, and taking oldest first.
const lots = [
  { id: 1, amountCents: 500, depositedAt: at(0), unlocksAt: at(30) },
  { id: 2, amountCents: 300, depositedAt: at(5), unlocksAt: at(35) },
  { id: 3, amountCents: 0, depositedAt: at(1), unlocksAt: at(31) },
  { id: 4, amountCents: 200, depositedAt: at(20), unlocksAt: at(50) },
];
const view = investView(lots, at(32));
assert.equal(view.invested, 1000);
assert.equal(view.unlocked, 500);
assert.deepEqual(view.nextUnlock, { at: at(35), cents: 300 });
assert.equal(view.nextInterestAt?.getTime(), at(35).getTime(), "lot 2's first mark");
assert.equal(takeFromLots(lots, 600, at(32)), null, "only $5 unlocked");
assert.deepEqual(takeFromLots(lots, 600, at(36)), [{ lotId: 1, cents: 500 }, { lotId: 2, cents: 100 }]);

// Stars into money: whole steps only.
assert.equal(starsToConvert(190, 100), 100);
assert.equal(starsToConvert(99, 100), 0);
assert.equal(starsToConvert(350, 100), 300);
assert.equal(starsToConvert(500, null), 0);

// Settings.
assert.deepEqual(checkSettings({ investRatePct: 5 }, BUCKET_DEFAULTS), { ok: true, settings: { ...BUCKET_DEFAULTS, investRatePct: 5 } });
assert.deepEqual(checkSettings({ starsEvery: null }, { ...BUCKET_DEFAULTS, starsEvery: 100 }), { ok: true, settings: BUCKET_DEFAULTS });
assert.equal(checkSettings({ investRatePct: 51 }, BUCKET_DEFAULTS).ok, false);
assert.equal(checkSettings({ investLockDays: 0 }, BUCKET_DEFAULTS).ok, false);
assert.equal(checkSettings({ giveMatchPct: "lots" }, BUCKET_DEFAULTS).ok, false);

console.log("wallet bucket math: ok");
