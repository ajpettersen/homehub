// The pure rules behind Spend, Invest and Give (lib/walletBucketMath.ts).
import assert from "node:assert/strict";
import {
  BUCKET_DEFAULTS,
  CARRY_UNITS,
  MAX_DAYS_PER_RUN,
  accrualStart,
  accrueLot,
  checkSettings,
  checkSplit,
  compoundDaily,
  creditCutoff,
  dailyBpFor,
  dayInterestUnits,
  investView,
  markAt,
  matchFor,
  parseCents,
  parseDailyPct,
  splitTarget,
  starsToConvert,
  takeFromLots,
  thirtyDayPct,
} from "../src/lib/walletBucketMath";

const DAY = 24 * 60 * 60 * 1000;
const t0 = new Date("2026-12-01T12:00:00Z");
const at = (days: number) => new Date(t0.getTime() + days * DAY);

// ── Daily interest ──────────────────────────────────────────────────────
// The rate: hundredths of a percent a day. Migration 0137's backfill turns
// the old "% per 30 days" into the daily rate whose 30 days compound to it.
assert.equal(dailyBpFor(25), 75, "production's 25% a month is 0.75% a day");
assert.equal(dailyBpFor(10), 32, "the old default");
assert.equal(dailyBpFor(50), 136);
assert.equal(dailyBpFor(0), 0);
assert.ok(Math.abs(thirtyDayPct(75) - 25.127) < 0.001, "0.75% a day is about 25% every 30 days");
assert.ok(Math.abs(thirtyDayPct(32) - 10.059) < 0.001);
assert.equal(BUCKET_DEFAULTS.investDailyBp, 32);

// One day: what the lot holds, plus the carried fraction, times the rate.
assert.equal(CARRY_UNITS, 1_000_000, "millionths of a cent");
assert.equal(dayInterestUnits(100, 0, 75), 750_000, "$1 at 0.75% is three quarters of a cent");
assert.equal(dayInterestUnits(100, 750_000, 75), 755_625, "the carried fraction earns too");
assert.equal(dayInterestUnits(100_000_000, 999_999, 200), 2_000_000_000_000 + 19_999, "exact for the biggest lot that earns");
assert.equal(dayInterestUnits(0, 9_000, 75), 0, "an empty lot earns nothing");
assert.equal(dayInterestUnits(-5, 0, 75), 0);
assert.equal(dayInterestUnits(100, 0, 0), 0);

// Nothing lost to rounding: a dollar at 0.75% earns under a cent a day, so
// flooring each day would pay nothing; carried, 30 days pay 25 cents (exact:
// $1.2513), and even 5 cents grows to 6.
const lotOf = (cents: number, days: number, bp = 75) => accrueLot({
  start: new Date(0), accruedDays: 0, carry: 0, bp, changes: [{ cents, at: new Date(0) }],
  interestCents: 0, until: new Date(days * DAY),
});
assert.deepEqual(lotOf(100, 1), { days: 1, carry: 750_000, cents: 0 }, "day one: nothing whole yet, the fraction is kept");
assert.deepEqual(lotOf(100, 2), { days: 2, carry: 505_625, cents: 1 }, "day two: the first cent");
assert.equal(lotOf(100, 30).cents, 25, "$1 for 30 days at 0.75% a day");
assert.equal(compoundDaily(100, 75, 30), 125);
assert.equal(compoundDaily(5, 75, 30), 6, "a small lot still grows");
assert.equal(compoundDaily(10_000, 75, 30), 12_512, "$100 for 30 days: $125.12 (exact $125.127)");
assert.equal(compoundDaily(10_000, 32, 365), 32_095, "a year at the default: within a cent of exact ($320.956)");
for (const [cents, bp, days] of [[1, 200, 400], [999, 1, 365], [12_345, 75, 90], [100_000, 136, 30]]) {
  const exact = cents * Math.pow(1 + bp / 10_000, days);
  const paid = compoundDaily(cents, bp, days);
  assert.ok(paid <= exact + 1e-6 && exact - paid < 1, `never more than exact, never a cent short (${cents}, ${bp}, ${days})`);
}
assert.ok(lotOf(100, 30).carry >= 0 && lotOf(100, 30).carry < CARRY_UNITS);

// Paying in pieces (a run a day, or catch-up in several runs) comes to the
// same as one long run: each run starts from the lot's days and carry, with
// the interest already paid counted in.
{
  const changes = [{ cents: 5_000, at: new Date(0) }];
  const whole = accrueLot({ start: new Date(0), accruedDays: 0, carry: 0, bp: 75, changes, interestCents: 0, until: new Date(500 * DAY) });
  assert.equal(whole.days, MAX_DAYS_PER_RUN, "one run catches up at most a year");
  let state = { days: 0, carry: 0, paid: 0 };
  for (const day of [1, 2, 3, 10, 200, 500, 500]) {
    const step = accrueLot({ start: new Date(0), accruedDays: state.days, carry: state.carry, bp: 75, changes, interestCents: state.paid, until: new Date(day * DAY) });
    state = { days: step.days, carry: step.carry, paid: state.paid + step.cents };
  }
  assert.equal(state.days, 500, "the next run does the rest");
  const oneGo = accrueLot({ start: new Date(0), accruedDays: 0, carry: 0, bp: 75, changes, interestCents: 0, until: new Date(500 * DAY), maxDays: 1_000 });
  assert.deepEqual({ days: state.days, carry: state.carry, cents: state.paid }, oneGo, "day by day equals all at once");
  const again = accrueLot({ start: new Date(0), accruedDays: 500, carry: state.carry, bp: 75, changes, interestCents: state.paid, until: new Date(500 * DAY) });
  assert.deepEqual(again, { days: 500, carry: state.carry, cents: 0 }, "a second run the same day pays nothing");
}

// A day earns on what was in the lot at its end: money moved out at day 10
// stops earning from that day; a lot over the ceiling earns nothing.
{
  const changes = [{ cents: 1_000, at: new Date(0) }, { cents: -1_000, at: new Date(9.5 * DAY) }];
  const out = accrueLot({ start: new Date(0), accruedDays: 0, carry: 0, bp: 75, changes, interestCents: 0, until: new Date(20 * DAY) });
  const nine = accrueLot({ start: new Date(0), accruedDays: 0, carry: 0, bp: 75, changes: changes.slice(0, 1), interestCents: 0, until: new Date(9 * DAY) });
  const kept = accrueLot({ start: new Date(0), accruedDays: 0, carry: 0, bp: 75, changes: changes.slice(0, 1), interestCents: 0, until: new Date(20 * DAY) });
  // Days 10 to 20 earn only on the interest left behind (69 cents).
  const leftBehind = compoundDaily(nine.cents, 75, 11) - nine.cents;
  assert.equal(out.days, 20);
  assert.ok(Math.abs(out.cents - (nine.cents + leftBehind)) <= 1, "after the money left, only its interest earns");
  assert.ok(kept.cents - out.cents > 50, "money that stayed earned far more");
  assert.equal(accrueLot({ start: new Date(0), accruedDays: 0, carry: 0, bp: 75, changes: [{ cents: 500, at: new Date(0) }], interestCents: 0, until: new Date(10 * DAY), ceiling: 400 }).cents, 0);
}

// Where daily interest starts: the last 30-day mark the old interest paid,
// else the deposit. A lot from before 0137 loses no partial month.
{
  const deposited = at(0);
  assert.equal(accrualStart({ depositedAt: deposited, paidMarks: 0 }).getTime(), deposited.getTime(), "no mark paid: its deposit");
  assert.equal(accrualStart({ depositedAt: deposited, paidMarks: 1 }).getTime(), at(30).getTime(), "past its first mark: from day 30");
  assert.equal(accrualStart({ depositedAt: deposited, paidMarks: 2 }).getTime(), at(60).getTime(), "an old server paid day 60: from day 60");
  // A deposit 10 days in at the switch gets those 10 days, compounding.
  const ten = accrueLot({ start: accrualStart({ depositedAt: deposited, paidMarks: 0 }), accruedDays: 0, carry: 0, bp: 75,
    changes: [{ cents: 10_000, at: deposited }], interestCents: 0, until: at(10) });
  assert.equal(ten.days, 10, "10 days in: 10 days of interest");
  assert.equal(ten.cents, compoundDaily(10_000, 75, 10) - 10_000);
  // Past a paid mark (day 30, 10% paid as 1000 cents), only the 5 days since it.
  const past = accrueLot({ start: accrualStart({ depositedAt: deposited, paidMarks: 1 }), accruedDays: 0, carry: 0, bp: 75,
    changes: [{ cents: 10_000, at: deposited }], interestCents: 1_000, until: at(35) });
  assert.equal(past.days, 5, "only the days since the mark");
  assert.equal(past.cents, compoundDaily(11_000, 75, 5) - 11_000);
}

// One wallet row a kid a day: days are credited up to the last midnight (UTC).
assert.equal(creditCutoff(new Date("2026-12-18T15:30:00Z")).toISOString(), "2026-12-18T00:00:00.000Z");
assert.equal(creditCutoff(new Date("2026-12-18T00:00:00Z")).toISOString(), "2026-12-18T00:00:00.000Z");

// The old 30-day marks (how far back a lot's paid marks reach).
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
assert.deepEqual(view.locked, [{ at: at(35), cents: 300 }, { at: at(50), cents: 200 }], "every locked deposit, soonest first (empty lots left out)");
assert.equal(view.lockedCount, 2);
assert.deepEqual(investView([...lots, { id: 5, amountCents: 50, depositedAt: at(5), unlocksAt: at(35) }], at(32)).nextUnlock, { at: at(35), cents: 350 }, "deposits opening together add up");
assert.equal(takeFromLots(lots, 600, at(32)), null, "only $5 unlocked");
assert.deepEqual(takeFromLots(lots, 600, at(36)), [{ lotId: 1, cents: 500 }, { lotId: 2, cents: 100 }]);

// Stars into money: whole steps only.
assert.equal(starsToConvert(190, 100), 100);
assert.equal(starsToConvert(99, 100), 0);
assert.equal(starsToConvert(350, 100), 300);
assert.equal(starsToConvert(500, null), 0);

// Settings: the daily rate in percent a day, 0 to 2, at most two decimals.
assert.equal(parseDailyPct("0.75"), 75);
assert.equal(parseDailyPct(0.75), 75);
assert.equal(parseDailyPct(" 1.5 "), 150);
assert.equal(parseDailyPct("2"), 200);
assert.equal(parseDailyPct(0), 0);
assert.equal(parseDailyPct(".5"), 50);
assert.equal(parseDailyPct(0.29), 29, "no floating-point surprises");
assert.equal(parseDailyPct(1.13), 113);
for (const bad of ["2.01", 2.5, "0.755", 0.001, -1, "-0.5", "", " ", "abc", "1e-1", null, undefined, true, Number.NaN, Infinity, "0,75"]) {
  assert.equal(parseDailyPct(bad), null, `refused: ${String(bad)}`);
}
assert.deepEqual(checkSettings({ investDailyPct: "0.75" }, BUCKET_DEFAULTS), { ok: true, settings: { ...BUCKET_DEFAULTS, investDailyBp: 75 } });
assert.deepEqual(checkSettings({ investRatePct: 5 }, BUCKET_DEFAULTS), { ok: true, settings: BUCKET_DEFAULTS }, "the old monthly rate is ignored");
assert.deepEqual(checkSettings({ starsEvery: null }, { ...BUCKET_DEFAULTS, starsEvery: 100 }), { ok: true, settings: BUCKET_DEFAULTS });
assert.equal(checkSettings({ investDailyPct: 3 }, BUCKET_DEFAULTS).ok, false);
assert.equal(checkSettings({ investDailyPct: "0.123" }, BUCKET_DEFAULTS).ok, false);
assert.equal(checkSettings({ investLockDays: 0 }, BUCKET_DEFAULTS).ok, false);
assert.equal(checkSettings({ giveMatchPct: "lots" }, BUCKET_DEFAULTS).ok, false);

console.log("wallet bucket math: ok");
