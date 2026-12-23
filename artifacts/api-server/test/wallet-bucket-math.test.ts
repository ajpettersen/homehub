// The pure rules behind Spend, Invest and Give (lib/walletBucketMath.ts).
import assert from "node:assert/strict";
import {
  BUCKET_DEFAULTS,
  CARRY_UNITS,
  MAX_DAYS_PER_RUN,
  INCOME_TAX_FIRST_YEAR,
  accrualStart,
  accrueLot,
  afterMoves,
  checkSettings,
  checkSplit,
  compoundDaily,
  creditCutoff,
  dailyBpFor,
  dayInterestUnits,
  growthIn,
  growthShare,
  growthTax,
  investView,
  markAt,
  matchFor,
  ownDonations,
  parseCents,
  parseDailyPct,
  planInvestMove,
  splitTarget,
  starsToConvert,
  takeFromLots,
  thirtyDayPct,
  yearIn,
  yearTax,
  yearTaxText,
  type GiveChange,
  type TaxLot,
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

// ── Taxes (migration 0146) ──────────────────────────────────────────────
// The growth in a lot: interest less growth already moved out, within what's in it.
assert.equal(growthIn({ amountCents: 1040, interestCents: 40, growthOut: 0 }), 40);
assert.equal(growthIn({ amountCents: 1040, interestCents: 40, growthOut: 15 }), 25);
assert.equal(growthIn({ amountCents: 20, interestCents: 40, growthOut: 0 }), 20, "never more than what's left (old moves counted deposit first)");
assert.equal(growthIn({ amountCents: 1000, interestCents: 0, growthOut: 0 }), 0);
assert.equal(growthIn({ amountCents: 1000, interestCents: 10, growthOut: 30 }), 0, "never below zero");

// Its share of a move: proportional, rounded down; the rest of a lot takes all of it.
assert.equal(growthShare(1040, 1040, 40), 40, "the whole lot: all its growth");
assert.equal(growthShare(520, 1040, 40), 20, "half: half");
assert.equal(growthShare(100, 1040, 40), 3, "3.84 rounds down: deposit first by a fraction");
assert.equal(growthShare(2000, 1040, 40), 40, "more than the lot is still the lot");
assert.equal(growthShare(0, 1040, 40), 0);
assert.equal(growthShare(500, 1040, 0), 0, "no growth, no share");
// Taken bit by bit, every cent of growth is counted exactly once.
{
  let amount = 1000;
  let growth = 37;
  let counted = 0;
  for (const take of [1, 333, 7, 100, 250, 9]) {
    const share = growthShare(take, amount, growth);
    assert.ok(share >= 0 && share <= take);
    assert.ok(take - share <= amount - growth, "the deposit left never goes negative");
    counted += share;
    amount -= take;
    growth -= share;
  }
  counted += growthShare(amount, amount, growth);
  assert.equal(counted, 37);
}

// The tax on growth: whole cents now, the fraction carried in the lot.
assert.deepEqual(growthTax(40, 25, 0), { cents: 10, carry: 0 });
assert.deepEqual(growthTax(3, 25, 0), { cents: 0, carry: 750_000 }, "75% of a cent waits");
assert.deepEqual(growthTax(3, 25, 750_000), { cents: 1, carry: 500_000 }, "and is paid once it adds up");
assert.deepEqual(growthTax(40, 0, 123), { cents: 0, carry: 123 }, "0% is off and keeps the carry");
assert.deepEqual(growthTax(0, 25, 500_000), { cents: 0, carry: 500_000 }, "no growth, no tax");
assert.deepEqual(growthTax(1, 100, 0), { cents: 1, carry: 0 });
{
  // Four moves of 1 cent of growth at 25%: one cent of tax in all, as on the whole.
  let carry = 0;
  let paid = 0;
  for (let i = 0; i < 4; i += 1) {
    const owed = growthTax(1, 25, carry);
    paid += owed.cents;
    carry = owed.carry;
  }
  assert.equal(paid, 1);
  assert.equal(carry, 0);
}

// A move over lots, oldest first, each part with its growth and tax.
{
  const now = at(60);
  const lot = (id: number, amountCents: number, interestCents: number, depositDay: number, extra: Partial<TaxLot> = {}): TaxLot => ({
    id, amountCents, interestCents, growthOut: 0, taxCarry: 0,
    depositedAt: at(depositDay), unlocksAt: at(depositDay + 30), ...extra,
  });
  const lots = [lot(2, 520, 20, 5), lot(1, 1040, 40, 1), lot(3, 500, 50, 45)];
  const whole = planInvestMove(lots, 1040, now, 25)!;
  assert.deepEqual(whole.parts, [{ lotId: 1, cents: 1040, growth: 40, tax: 10, carry: 0 }], "the oldest lot first");
  assert.equal(whole.tax, 10);
  assert.equal(whole.growth, 40);
  const partial = planInvestMove(lots, 1300, now, 25)!;
  assert.deepEqual(partial.parts, [
    { lotId: 1, cents: 1040, growth: 40, tax: 10, carry: 0 },
    { lotId: 2, cents: 260, growth: 10, tax: 2, carry: 500_000 },
  ], "a partial lot: its share of the growth, the half cent carried");
  assert.equal(partial.tax, 12);
  assert.equal(planInvestMove(lots, 1561, now, 25), null, "a locked lot can't be moved");
  const free = planInvestMove(lots, 1300, now, 0)!;
  assert.equal(free.tax, 0, "Give: no tax");
  assert.equal(free.growth, 50, "but the growth is still said, so it's never counted again");
  // After that move, the next one takes what's left: lot 2's other half, growth 10, tax 2.5 + 0.5 carried = 3.
  const after = afterMoves(lots, [1300], now, 25);
  assert.equal(after.find(l => l.id === 1)!.amountCents, 0);
  assert.equal(after.find(l => l.id === 2)!.growthOut, 10);
  const next = planInvestMove(after, 260, now, 25)!;
  assert.deepEqual(next.parts, [{ lotId: 2, cents: 260, growth: 10, tax: 3, carry: 0 }]);
  assert.equal(partial.tax + next.tax, 15, "the same as taxing all 60 cents of growth at once");
  // A lot with no interest pays nothing.
  assert.equal(planInvestMove([lot(9, 1000, 0, 1)], 500, now, 25)!.tax, 0);
}

// The yearly tax: what counts and the write-off.
assert.equal(INCOME_TAX_FIRST_YEAR, 2027);
assert.deepEqual(yearTax(2027, 4800, 600, 25), { earned: 4800, donated: 600, taxable: 4200, ratePct: 25, cents: 1050 });
assert.equal(yearTax(2027, 4800, 9000, 25).taxable, 0, "donations never take taxable income below zero");
assert.equal(yearTax(2027, 4800, 9000, 25).cents, 0);
assert.equal(yearTax(2026, 4800, 0, 25).cents, 0, "nothing before 2027");
assert.equal(yearTax(2027, 4800, 0, 0).cents, 0, "0% is off");
assert.equal(yearTax(2027, 333, 0, 25).cents, 83, "rounded down to the cent");
assert.equal(yearTaxText(2027, yearTax(2027, 4800, 600, 25)), "2027 taxes: 25% of $48.00 earned, less $6.00 donated");
assert.equal(yearTaxText(2027, yearTax(2027, 4800, 0, 25)), "2027 taxes: 25% of $48.00 earned");

// The kid's own share of donations: the parents' match is never theirs to write off.
{
  const d = (day: number) => at(day);
  const from = d(10);
  const to = d(40);
  const changes: GiveChange[] = [
    { at: d(1), kind: "own", cents: 500 },
    { at: d(1), kind: "match", cents: 500 },
    { at: d(20), kind: "out", cents: -600 },
  ];
  assert.equal(ownDonations(changes, from, to), 300, "half of Give was the match");
  assert.equal(ownDonations(changes, d(21), to), 0, "a donation outside the year isn't counted");
  assert.equal(ownDonations([
    { at: d(1), kind: "own", cents: 333 },
    { at: d(1), kind: "match", cents: 333 },
    { at: d(20), kind: "out", cents: -333 },
  ], from, to), 167, "the kid's share gets the odd cent");
  assert.equal(ownDonations([
    { at: d(1), kind: "own", cents: 500 },
    { at: d(2), kind: "own", cents: -500 },
    { at: d(3), kind: "match", cents: 200 },
    { at: d(20), kind: "out", cents: -200 },
  ], from, to), 0, "money undone before the match: the donation was all match");
  assert.equal(ownDonations([
    { at: d(1), kind: "own", cents: 400 },
    { at: d(20), kind: "out", cents: -400 },
  ], from, to), 400, "no match: all theirs");
  // Last year's donation used up some own money first.
  assert.equal(ownDonations([
    { at: d(1), kind: "own", cents: 1000 },
    { at: d(5), kind: "out", cents: -600 },
    { at: d(6), kind: "match", cents: 400 },
    { at: d(20), kind: "out", cents: -800 },
  ], from, to), 400);
}

// The year on the household's clock.
assert.equal(yearIn(new Date("2028-01-01T03:00:00Z"), "America/Chicago"), 2027, "still Dec 31 in Minnesota");
assert.equal(yearIn(new Date("2028-01-01T06:00:00Z"), "America/Chicago"), 2028);
assert.equal(yearIn(new Date("2028-01-01T03:00:00Z"), "UTC"), 2028);
assert.equal(yearIn(new Date("2028-01-01T03:00:00Z"), "Not/AZone"), 2028, "an odd zone counts as UTC");

// The two tax rates are settings (0 = off, at most 100).
assert.deepEqual(BUCKET_DEFAULTS.investTaxPct, 25);
assert.deepEqual(BUCKET_DEFAULTS.incomeTaxPct, 25);
assert.deepEqual(checkSettings({ investTaxPct: 0, incomeTaxPct: "30" }, BUCKET_DEFAULTS),
  { ok: true, settings: { ...BUCKET_DEFAULTS, investTaxPct: 0, incomeTaxPct: 30 } });
assert.equal(checkSettings({ investTaxPct: 101 }, BUCKET_DEFAULTS).ok, false);
assert.equal(checkSettings({ incomeTaxPct: -1 }, BUCKET_DEFAULTS).ok, false);
assert.equal(checkSettings({ incomeTaxPct: 12.5 }, BUCKET_DEFAULTS).ok, false);

console.log("wallet bucket math: ok");
