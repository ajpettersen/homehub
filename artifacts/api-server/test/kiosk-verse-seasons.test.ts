// The wall screen's seasonal verse of the day (owner, 2026-12-18: "Bible verses should be more seasonal"):
// lib/kioskVerseCalendar.ts (what a date is), lib/kioskVerseSeasons.ts (the seasonal verses), lib/kioskVerse.ts.
import assert from "node:assert/strict";
import { cleanLine, easter, finishItems } from "../src/lib/kioskTicker";
import { VERSES, type Verse } from "../src/lib/kioskVerses";
import { DAY_VERSES, SEASON_VERSES } from "../src/lib/kioskVerseSeasons";
import {
  SEASON_USES_MAX, VERSE_LABELS, dateOfDay, dayNumber, poolIndex, versePlan, verseSlot,
  type VerseDay, type VersePool, type VerseSlot,
} from "../src/lib/kioskVerseCalendar";
import { verseForDate, verseIndex, verseOfTheDay } from "../src/lib/kioskVerse";

const POOLS = Object.keys(SEASON_USES_MAX) as VersePool[];
const DAYS = Object.keys(DAY_VERSES) as VerseDay[];
const nameOf = (slot: VerseSlot) => slot.kind === "day" ? slot.day : slot.kind === "pool" ? slot.pool : "general";
const what = (date: string) => nameOf(verseSlot(dayNumber(date)));

// ── Easter (anonymous Gregorian computus), against published dates ─────────
for (const [year, date] of [
  [1818, "1818-03-22"], [1943, "1943-04-25"], [2000, "2000-04-23"], [2008, "2008-03-23"], [2011, "2011-04-24"],
  [2019, "2019-04-21"], [2024, "2024-03-31"], [2025, "2025-04-20"], [2026, "2026-04-05"], [2027, "2027-03-28"],
  [2028, "2028-04-16"], [2029, "2029-04-01"], [2030, "2030-04-21"], [2038, "2038-04-25"], [2285, "2285-03-22"],
] as const) assert.equal(easter(year), date, `Easter ${year}`);

// ── dates ───────────────────────────────────────────────────────────────────
assert.equal(dayNumber("1970-01-01"), 0);
assert.equal(dateOfDay(dayNumber("2026-12-18")), "2026-12-18");
for (const bad of ["2026-02-30", "not a date", "2026-1-5", ""]) assert.ok(Number.isNaN(dayNumber(bad)), bad);
assert.equal(versePlan("not a date").kind, "general");

// ── the season calendar's edges ─────────────────────────────────────────────
{
  const expect = (date: string, name: string) => assert.equal(what(date), name, date);
  const everyOther = (date: string, name: string, other = "general") =>
    assert.equal(what(date), dayNumber(date) % 2 === 0 ? name : other, date);

  // Christmas 2026 is a Friday: Advent from Sunday Nov 29, right after Thanksgiving week (Nov 22–28).
  everyOther("2026-11-21", "fall");
  expect("2026-11-22", "thanksgiving");
  expect("2026-11-26", "thanksgivingDay");
  expect("2026-11-28", "thanksgiving");
  expect("2026-11-29", "advent");
  expect("2026-12-16", "advent");
  expect("2026-12-17", "adventLastWeek");
  expect("2026-12-18", "adventLastWeek");
  expect("2026-12-23", "adventLastWeek");
  expect("2026-12-24", "christmasEve");
  expect("2026-12-25", "christmasDay");
  expect("2026-12-26", "christmas");
  expect("2026-12-31", "christmas");
  expect("2027-01-01", "newYearsDay");
  for (const date of ["2027-01-02", "2027-01-03", "2027-01-04", "2027-01-05"]) everyOther(date, "christmas", "newYear");
  expect("2027-01-06", "epiphany");
  everyOther("2027-01-07", "winter");
  everyOther("2027-02-28", "winter");
  // Christmas Eve as Advent's fourth Sunday (2023, 2028): Advent starts Dec 3, Dec 24 is still Christmas Eve.
  for (const year of [2023, 2028]) {
    assert.equal(new Date(`${year}-12-24T00:00:00Z`).getUTCDay(), 0);
    everyOther(`${year}-12-02`, "winter");
    expect(`${year}-12-03`, "advent");
    expect(`${year}-12-24`, "christmasEve");
  }
  // Christmas on a Sunday (2022): Advent starts Nov 27, the day after Thanksgiving week ends.
  expect("2022-11-26", "thanksgiving");
  expect("2022-11-27", "advent");
  // Easter 2027 (Mar 28): Ash Wednesday Feb 10, Lent to Mar 20, Holy Week, Eastertide, Ascension May 6, Pentecost May 16.
  everyOther("2027-02-09", "winter");
  expect("2027-02-10", "ashWednesday");
  everyOther("2027-02-11", "lent");
  expect("2027-02-14", "valentinesDay"); // inside Lent, still Valentine's Day
  everyOther("2027-03-20", "lent");
  expect("2027-03-21", "palmSunday");
  for (const date of ["2027-03-22", "2027-03-23", "2027-03-24"]) expect(date, "holyWeek");
  expect("2027-03-25", "maundyThursday");
  expect("2027-03-26", "goodFriday");
  expect("2027-03-27", "holySaturday");
  expect("2027-03-28", "easterDay");
  everyOther("2027-03-29", "eastertide");
  expect("2027-05-06", "ascensionDay");
  expect("2027-05-09", "mothersDay"); // inside Eastertide
  everyOther("2027-05-15", "eastertide");
  expect("2027-05-16", "pentecost");
  everyOther("2027-05-17", "spring");
  everyOther("2027-06-01", "summer");
  expect("2027-06-20", "fathersDay");
  // Ash Wednesday on Valentine's Day (2024), Pentecost on Mother's Day (2008): the Church year wins.
  expect("2024-02-14", "ashWednesday");
  expect("2008-05-11", "pentecost");
  // A late Easter (2038, Apr 25) leaves early March ordinary and runs Eastertide into June.
  everyOther("2038-03-09", "spring");
  expect("2038-03-10", "ashWednesday");
  expect("2038-06-13", "pentecost");
  everyOther("2038-06-12", "eastertide");
  // Back to school: Labor Day 2026 is Sep 7; Tuesday to Friday after it.
  everyOther("2026-09-07", "fall");
  for (const date of ["2026-09-08", "2026-09-11"]) expect(date, "backToSchool");
  everyOther("2026-09-12", "fall");
  everyOther("2026-08-31", "summer");
}

// ── every verse obeys the list's rules ──────────────────────────────────────
const allVerses: Array<{ where: string; verse: Verse }> = [
  ...VERSES.map(verse => ({ where: "general", verse })),
  ...DAYS.map(day => ({ where: day, verse: DAY_VERSES[day] })),
  ...POOLS.flatMap(pool => SEASON_VERSES[pool].map(verse => ({ where: pool, verse }))),
];
for (const { where, verse: [reference, text] } of allVerses) {
  const label = `${where}: ${reference}`;
  assert.match(reference, /^[1-3]? ?[A-Z][a-z]+(?: [a-z]+ [A-Z][a-z]+)? \d+:\d+(?:-\d+)?$/, label);
  assert.ok(text.length >= 10, label);
  assert.ok(`${text} — ${reference} (BSB)`.length <= 200, `${label} fits one ticker line`);
  assert.equal(cleanLine(text, 400), text, `${label} is plain words`);
  assert.equal((text.match(/“/g) ?? []).length, (text.match(/”/g) ?? []).length, `${label} has paired quotes`);
  assert.ok((text.match(/‘/g) ?? []).length <= (text.match(/’/g) ?? []).length, `${label} has paired single quotes`);
  assert.ok(!/"/.test(text), `${label} uses the BSB's own quotation marks`);
  assert.ok(/^[“‘]?[A-Z]/.test(text) && /[.!?][”’]*$/.test(text), `${label} is a whole sentence`);
  assert.ok(!/^(A Psalm|A song|Of David|For the choirmaster)/i.test(text) && !/\bSelah\b/.test(text), `${label} has no heading`);
  assert.ok(!/\bYah(weh)?\b/i.test(text), `${label} says "the LORD", not Yahweh or Yah`);
}
// Each verse (and each verse inside a range) is in one place only, and no two share the same words.
{
  const verseNumbers = new Map<string, string>();
  const texts = new Map<string, string>();
  for (const { where, verse: [reference, text] } of allVerses) {
    const [, book, from, to] = /^(.+ \d+):(\d+)(?:-(\d+))?$/.exec(reference)!;
    for (let v = Number(from); v <= Number(to ?? from); v++) {
      const key = `${book}:${v}`;
      assert.ok(!verseNumbers.has(key), `${key} is in ${verseNumbers.get(key)} and ${where}`);
      verseNumbers.set(key, where);
    }
    assert.ok(!texts.has(text), `${reference} (${where}) has the same words as ${texts.get(text)}`);
    texts.set(text, `${reference} (${where})`);
  }
}
// The general list still covers a year; Christmas and Easter have the verses they're known for.
assert.ok(VERSES.length >= 366);
assert.equal(DAY_VERSES.christmasDay[0], "Luke 2:11");
assert.equal(DAY_VERSES.easterDay[0], "Matthew 28:6");
// The card names every day and Church season; the four seasons of the year go unnamed.
for (const name of [...DAYS, ...POOLS]) {
  const plain = ["winter", "spring", "summer", "fall"].includes(name);
  assert.ok(plain ? VERSE_LABELS[name] === null : VERSE_LABELS[name], name);
}

// ── over six centuries: every season fits its pool and never repeats a verse ─
{
  // From 1899, so the winter that began in December 1899 is counted from its first day.
  const first = dayNumber("1899-01-01"), last = dayNumber("2500-12-31");
  const slots: VerseSlot[] = [];
  for (let day = first; day <= last; day++) slots.push(verseSlot(day));
  const uses = new Map<string, number>();
  const shown = new Map<string, Set<string>>();
  const most = Object.fromEntries(POOLS.map(pool => [pool, 0])) as Record<VersePool, number>;
  const seen = new Set<string>();
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    seen.add(nameOf(slot));
    if (slot.kind !== "pool" || slot.start < first) continue;
    const key = `${slot.pool}@${slot.start}`;
    const use = uses.get(key) ?? 0;
    uses.set(key, use + 1);
    most[slot.pool] = Math.max(most[slot.pool], use + 1);
    const verses = SEASON_VERSES[slot.pool];
    const [reference] = verses[poolIndex(slot.pool, slot.start, use, verses.length)];
    const season = shown.get(key) ?? new Set<string>();
    assert.ok(!season.has(reference), `${slot.pool} starting ${dateOfDay(slot.start)} shows ${reference} twice`);
    season.add(reference);
    shown.set(key, season);
    // versePlan counts the same way (spot-checked: every 7th day, and all of 2026–2028).
    const day = first + i;
    if (i % 7 === 0 || (day >= dayNumber("2026-01-01") && day <= dayNumber("2028-12-31"))) {
      const plan = versePlan(dateOfDay(day));
      assert.ok(plan.kind === "pool" && plan.pool === slot.pool && plan.start === slot.start && plan.use === use, dateOfDay(day));
    }
  }
  assert.deepEqual(most, SEASON_USES_MAX, "SEASON_USES_MAX is the most days each season draws from its pool");
  for (const pool of POOLS) {
    assert.ok(SEASON_VERSES[pool].length >= SEASON_USES_MAX[pool], `${pool} has ${SEASON_VERSES[pool].length} verses for up to ${SEASON_USES_MAX[pool]} days`);
  }
  for (const name of [...DAYS, ...POOLS, "general"]) assert.ok(seen.has(name), `${name} happens`);
}

// ── ordinary days: the general list never repeats within a year ────────────
for (let year = 2020; year <= 2060; year++) {
  const general = new Set<number>();
  let count = 0;
  for (let day = dayNumber(`${year}-01-01`); day <= dayNumber(`${year}-12-31`); day++) {
    if (verseSlot(day).kind !== "general") continue;
    general.add(verseIndex(dateOfDay(day)));
    count++;
  }
  assert.equal(general.size, count, `no general verse twice in ${year}`);
  // About half of the ordinary days, and a third of the year or more, are still the general list.
  assert.ok(count >= 120 && count <= 190, `${year}: ${count} general days`);
}

// ── the line and the card ───────────────────────────────────────────────────
{
  // Christmas Day and Easter: the fixed verse, named on the card.
  const christmas = verseOfTheDay("2026-12-25");
  assert.equal(christmas.text, "Today in the city of David a Savior has been born to you. He is Christ the Lord! — Luke 2:11 (BSB)");
  assert.equal(christmas.detail, "Luke 2:11, Berean Standard Bible\nFor Christmas Day");
  assert.equal(verseOfTheDay("2027-03-28").text, "He is not here; He has risen, just as He said! Come, see the place where He lay. — Matthew 28:6 (BSB)");
  // Today (2026-12-18) is in Advent's last week.
  const today = verseForDate("2026-12-18");
  assert.equal(today.season, "adventLastWeek");
  assert.ok(SEASON_VERSES.adventLastWeek.includes(today.verse));
  assert.match(verseOfTheDay("2026-12-18").detail!, /\nFor Advent$/);
  // A day of winter: the winter pool, nothing more on the card.
  const winterDay = "2027-01-08";
  assert.equal(verseForDate(winterDay).season, "winter");
  assert.doesNotMatch(verseOfTheDay(winterDay).detail!, /\n/);
  assert.equal(verseOfTheDay("2026-09-08").detail!.split("\n")[1], "For the new school year");
  // An ordinary general day: the general list, no season on the card.
  assert.equal(what("2026-10-13"), "general");
  const ordinary = verseOfTheDay("2026-10-13");
  const [reference, text] = VERSES[verseIndex("2026-10-13")];
  assert.equal(ordinary.text, `${text} — ${reference} (BSB)`);
  assert.equal(ordinary.detail, `${reference}, Berean Standard Bible`);
  // Every day of the next 400: whole, never cut, and the same all day.
  for (let day = dayNumber("2026-12-18"); day < dayNumber("2026-12-18") + 400; day++) {
    const date = dateOfDay(day);
    const item = verseOfTheDay(date);
    const { verse: [ref, words] } = verseForDate(date);
    assert.equal(item.text, `${words} — ${ref} (BSB)`, date);
    assert.equal(finishItems([{ ...item, rank: 0, at: 0 }])[0].text, item.text, date);
    assert.deepEqual(verseOfTheDay(date), item);
    assert.notEqual(verseOfTheDay(dateOfDay(day + 1)).text, item.text, `${date} and the next day differ`);
  }
}

console.log("kiosk verse seasons tests passed");
