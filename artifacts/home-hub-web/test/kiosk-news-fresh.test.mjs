// The family news doesn't repeat itself (the owner, 2026-12-29): sixty mornings from before a winter break, through
// it, a holiday, a teacher day and a snow day. No written line back within two weeks (nor within a break), one
// shoutout a day, nothing covered twice, only true things about school, the same show when it's played again.
// Every name is made up. NEWS_SAMPLES=1 prints five whole shows.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";

process.env.TZ = "America/Chicago";
registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith("@/")) return next(new URL(`../src/${specifier.slice(2)}.ts`, import.meta.url).href, context);
    return next(specifier, context);
  },
});
const show = await import("../src/lib/kioskNewsShow.ts");
const { lineOk, newsFacts } = await import("../src/lib/kioskNewsFacts.ts");
const phrases = await import("../src/lib/kioskNewsPhrases.ts");
const daysOff = await import("../src/lib/kioskNewsDaysOff.ts");
const { dayOffReason, isSchoolDay } = await import("../src/components/kiosk/kioskSchool.ts");
const { listenedForWord } = await import("../src/lib/showWords.ts");
const { saysName } = await import("../src/lib/kioskWakeName.ts");

const add = (date, days) => new Date(Date.parse(`${date}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const weekdayOf = date => new Date(`${date}T12:00:00Z`).getUTCDay();
const isWeekend = date => [0, 6].includes(weekdayOf(date));

// ── The made-up family's sixty days ──
const FIRST = "2026-12-14";
const DAYS = Array.from({ length: 60 }, (_, i) => add(FIRST, i));
const OFF = new Map([
  ...Array.from({ length: 12 }, (_, i) => [add("2026-12-21", i), "winter"]).filter(([date]) => !isWeekend(date)),
  ["2027-01-18", "holiday"], ["2027-01-29", "teacher"], ["2027-02-03", "snow"],
]);
const LATE = "2027-01-13";
const KIDS = [{ id: "3", name: "Mia", color: "#1", initials: "M" }, { id: "4", name: "Leo", color: "#2", initials: "L" }, { id: "5", name: "Zuri", color: "#3", initials: "Z" }];
const person = id => ({ id, name: KIDS.find(kid => kid.id === id)?.name ?? "Family", color: "#1", initials: "X" });
const event = (title, start, people) => ({ id: `${title}${start}`, title, start: start.length === 10 ? start : new Date(start).toISOString(), end: null, allDay: start.length === 10, calendar: "Family", kind: "family", people: people.map(person) });
const WEEK = { 0: [], 1: [["Hockey practice", "17:30", ["3"]]], 2: [["Piano lesson", "16:00", ["4"]], ["Swim lessons", "18:00", ["5"]]], 3: [], 4: [["Hockey practice", "17:30", ["3"]], ["Basketball practice", "18:30", ["4"]]], 5: [["Family movie night", "19:00", ["0"]]], 6: [["Hockey game", "10:30", ["3"]]] };
const DINNERS = ["Taco bowls", "Chicken noodle soup", "Pizza", "Spaghetti and meatballs", "Pancakes", "Chili"];
function weatherOn(date) {
  const i = DAYS.indexOf(date);
  const snowDay = date === "2027-02-03";
  const code = snowDay ? 73 : [1, 3, 73, 0, 2, 3, 71, 1, 45, 61][i % 10];
  const high = snowDay ? 24 : code === 61 ? 41 : [30, 27, 24, 34, 38][i % 5];
  const depth = snowDay || i % 4 === 2 || (i > 6 && i < 20) ? 3 : 0;
  return { temperatureF: high - 8, feelsLikeF: high - 14, windMph: 5, humidityPct: 60, code, isDay: true, highF: high, lowF: high - 14, rainChancePct: 80, sunrise: null, sunset: null,
    forecast: [{ date, highF: high, lowF: high - 14, code, rainChancePct: 80 }],
    hourly: Array.from({ length: 24 }, (_, h) => ({ time: `${date}T${String(h).padStart(2, "0")}:00`, tempF: high - 5, feelsLikeF: high - 12, code: h >= 10 ? code : 2, isDay: h > 7 && h < 17, snowDepthIn: depth })) };
}
/** What the server sends: three weeks back, two ahead, a fixed word for why. */
const schoolDays = today => [...OFF].map(([date, reason]) => ({ date, kind: "off", time: null, delayMinutes: null, reason }))
  .concat([{ date: LATE, kind: "late", time: null, delayMinutes: 120 }]).filter(day => day.date >= add(today, -21) && day.date <= add(today, 14))
  // Nobody knows about a snow day until that morning.
  .filter(day => day.reason !== "snow" || today >= day.date);
function dayInput(date) {
  const schoolDay = !isWeekend(date) && !OFF.has(date);
  const eventsOn = (day, i) => WEEK[weekdayOf(day)].map(([title, at, who]) => event(title, `${day}T${at}:00`, who)).slice(0, i % 9 === 8 ? 0 : 3);
  const i = DAYS.indexOf(date);
  const events = [...eventsOn(date, i), ...eventsOn(add(date, 1), i + 1)];
  if (!schoolDay && !isWeekend(date)) events.push(event("No school", date, ["0"]));
  if (date === "2027-01-20") events.push(event("Library book day", date, ["3"]));
  return {
    now: new Date(`${date}T07:00:00`), schoolDay, headlines: [], stars: KIDS.map((kid, n) => ({ memberId: kid.id, earned: 20 + n * 10 + (i % 7) })),
    routines: [{ kidName: "Mia", startsAt: "07:00", streak: 4, finished: false }], money: [], items: [],
    summary: {
      today: date, familyName: "Sample", kids: KIDS, weatherAlerts: { fetchedAt: `${date}T06:00:00Z`, alerts: [] }, weather: weatherOn(date),
      school: { recess: null, kidRecesses: [], days: schoolDays(date), rotationDay: schoolDay ? 1 + (i % 5) : null, menuWeek: [] },
      schoolMorning: schoolDay ? { enabled: true, startTime: null, hatchWake: null, breakfasts: [{ label: "Elementary", items: [["Bagel", "Cinnamon roll", "Pancakes"][i % 3]] }] } : null,
      routineDay: { schoolDay },
      departures: schoolDay ? [{ id: "d", name: "School bus", time: "07:55", windowMinutes: 10, announce: true }] : [],
      reminders: schoolDay && weekdayOf(date) === 3 ? [{ title: date === "2027-01-20" ? "Library book in your backpack" : "Gym shoes", personName: "Mia", doneToday: false }] : [],
      calendar: { configured: true, failedCalendars: [], pending: [], events },
      meals: [{ id: "m", dayOfWeek: weekdayOf(date), mealType: "dinner", meal: DINNERS[i % 6] }],
      countdowns: [{ id: "c", name: "Beach trip", date: "2027-02-20", daysLeft: Math.round((Date.parse("2027-02-20") - Date.parse(date)) / 86_400_000), emoji: null, source: "countdown" }],
      occasions: date === "2026-12-24" ? [{ id: "x", kind: "holiday", text: "Christmas is tomorrow!", daysAway: 1, names: [] }] : date === "2026-12-25" ? [{ id: "x", kind: "holiday", text: "Merry Christmas!", daysAway: 0, names: [] }] : [],
      game: null, points: null,
      upForGrabs: [{ id: "g", title: "Rake the yard", points: 20, paid: false, spotsLeft: 1, takenBy: [] }],
    },
  };
}

/** Anything that says the family isn't there. */
const AWAY = /(?:\b(?:is|are|we're|you're|they're|while|be|go|going|went) (?:all )?away\b|\b(?:vacant|empty house|house is empty|nobody's (?:in|here)|out of town|airport|(?:on|a) (?:big )?trip)\b)/i;

// ── Every written line, as a pattern with its gaps open ──
const LISTS = [];
(function collect(name, value) {
  if (typeof value === "function") return;
  if (Array.isArray(value)) {
    const lines = value.map(entry => (Array.isArray(entry) ? entry[1] : entry));
    LISTS.push({ name, size: lines.length, lines: lines.map(line => ({ line, on: new RegExp(line.replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace(/\{\w+\}/g, ".*?")) })) });
  } else if (value && typeof value === "object") for (const [key, inner] of Object.entries(value)) collect(name ? `${name}.${key}` : key, inner);
})("", { ...phrases, ...daysOff });
for (const { name, lines } of LISTS) {
  assert.equal(new Set(lines.map(entry => entry.line)).size, lines.length, `${name}: nothing twice in it`);
  for (const { line } of lines) {
    assert.equal(listenedForWord(line), null, `${name}: ${line}`);
    assert.doesNotMatch(line, AWAY, `never that the family's away: ${line}`);
    if (/[.!?]$/.test(line)) assert.ok(lineOk(line.replace(/\{\w+\}/g, "Mia")), `${name}: ${line}`);
  }
}
// Long enough: heard any day, two weeks; every other day by who opens, half that; the days off, a whole winter break.
const size = name => LISTS.find(list => list.name === name)?.size ?? assert.fail(name);
for (const name of ["SIGN_OFFS", "SKY.sun", "SKY.partly", "SKY.cloud", "SKY.rain", "SKY.snow", "MAYBE", "SCHOOL_HOURS", "GEAR", "HOT", "SCHOOL_ON", "BUS", "CALENDAR_LEADS", "GAME_DAY", "MORE", "REMINDERS", "DINNER", "BREAKFAST", "SCHOOL_BREAKFAST", "COUNTDOWN", "GAME", "RESULT_LEADS", "SHOUT_OPENS", "WARM", "JOKE_LEADS", "TRIVIA_LEADS", "CORRECTIONS", "GROANS"]) assert.ok(size(name) >= 14, `${name}: ${size(name)}`);
for (const name of ["HELLOS", "SLOW_HELLOS", "PENNY_HELLOS", "GOODBYES", "WALT_GOODBYES", "MORE_JOKES", "MORE_TRIVIA", "MORE_GROANS", "MORE_THINKING"]) assert.ok(size(name) >= 7, `${name}: ${size(name)}`);
for (const name of ["BREAK_LINES.winter.middle", "ANY_DAY_OFF", "DAY_OFF_IDEAS.snow", "DAY_OFF_IDEAS.cold", "DAY_OFF_IDEAS.wet", "DAY_OFF_IDEAS.warm", "DAY_OFF_IDEAS.any"]) assert.ok(size(name) >= 16, `${name}: ${size(name)}`);

const lists = name => LISTS.filter(list => list.name.startsWith(name)).flatMap(list => list.lines);
const inList = (name, line) => lists(name).some(entry => entry.on.test(line));

// ── Sixty mornings ──
const shows = new Map();
{
  let memory = null;
  let lines60 = 0;
  const last = new Map();
  let closest = Infinity;
  for (const [i, date] of DAYS.entries()) {
    const facts = newsFacts(dayInput(date));
    const { lines, next } = show.newsShow(facts, Infinity, show.newsCursors(memory, date));
    memory = show.newsPlaysAfter(memory, date, next);
    const said = lines.map(line => line.text);
    shows.set(date, { facts, lines });
    lines60 += lines.length;
    const all = said.join("\n");
    // Again that day: after a reload the same, and with nothing remembered at all every line of ours but the bits.
    assert.deepEqual(show.newsShow(newsFacts(dayInput(date)), Infinity, show.newsCursors(memory, date)).lines, lines, date);
    for (const line of said) {
      assert.ok(lineOk(line) && listenedForWord(line) === null && !saysName(line, "Homie"), `${date}: ${line}`);
      // One line, whole: never twice in a show, and not again for two weeks unless it's a plain fact.
      for (const list of LISTS) for (const entry of list.lines) {
        // Short patterns with a gap can match by accident ("{who}: {title}."); the real ones all carry words of their own.
        if (!entry.on.test(line)) continue;
        const before = last.get(entry.line);
        if (before !== undefined) { closest = Math.min(closest, i - before); assert.ok(i - before >= 14, `${date} ${list.name}, ${i - before} days on: ${line}`); }
        last.set(entry.line, i);
      }
    }
    assert.equal(new Set(said).size, said.length, date);

    // One shoutout, in total.
    assert.equal(said.filter(line => inList("SHOUT_OPENS", line)).length, 1, all);
    assert.ok(said.filter(line => inList("WARM", line) || inList("TEAM_SHOUTS", line) || /^You(?:'ve| earned| have|'re)\b.*(?:stars|times in a row)/.test(line)).length <= 1, all);

    // Nothing twice: each thing on today or tomorrow, the countdown, the dinner, the holiday, once.
    for (const e of facts.today) assert.ok(said.filter(line => line.toLowerCase().includes(e.title.toLowerCase()) && !/tomorrow/i.test(line)).length <= 1, `${date} ${e.title}: ${all}`);
    for (const word of ["Beach trip", "library book", "Christmas", "School bus", "Day \\d", DINNERS[i % 6]]) assert.ok((all.match(new RegExp(word, "gi")) ?? []).length <= 1 || word === "Pancakes", `${date}: ${word}\n${all}`);
    assert.ok(said.filter(line => /no school|school is back|winter break|snow day|day off/i.test(line)).length <= (facts.dayOff?.place === "first" ? 2 : 1), `${date}\n${all}`);

    // The calendar left out when there's nothing on it.
    if (facts.today.length === 0) assert.ok(!said.some(line => inList("CALENDAR_LEADS", line) || /wide open|nothing/i.test(line)), all);

    // Only true things about school, breaks and snow.
    const schoolDay = !isWeekend(date) && !OFF.has(date);
    if (schoolDay) assert.doesNotMatch(all, /no school today|day off!|snow day|(?:first|last|one more|another) day of (?:the|winter|spring) break/i);
    const next1 = add(date, 1);
    if (/no school tomorrow|school tomorrow!.*no|tomorrow[^\n]*no school/i.test(all)) assert.ok(OFF.has(next1), `${date}: ${all}`);
    if (/snow day/i.test(all)) assert.equal(OFF.get(date), "snow", date);
    if (said.some(line => inList("DAY_OFF_IDEAS.snow", line))) assert.ok(weatherOn(date).hourly[7].snowDepthIn >= 1, date);
    if (said.some(line => inList("DAY_OFF_IDEAS.wet", line))) assert.equal(weatherOn(date).code, 61, date);
    if (/winter break/i.test(all)) assert.ok(date >= "2026-12-18" && date <= "2027-01-03", date);
    assert.doesNotMatch(all, AWAY);
  }
  const place = date => shows.get(date).facts.dayOff;
  assert.deepEqual(["2026-12-18", "2026-12-19", "2026-12-20", "2026-12-21", "2026-12-25", "2026-12-27", "2027-01-02", "2027-01-03", "2027-01-04"].map(place), [null, { reason: "winter", place: "first" }, ...Array(5).fill({ reason: "winter", place: "middle" }), { reason: "winter", place: "last" }, null], "the weekends on both ends are the break's");
  assert.deepEqual(["2027-01-09", "2027-01-16", "2027-01-17", "2027-01-18", "2027-01-29", "2027-01-30", "2027-02-03"].map(place), [null, { reason: "long", place: "first" }, { reason: "long", place: "middle" }, { reason: "holiday", place: "last" }, { reason: "teacher", place: "first" }, { reason: "long", place: "middle" }, { reason: "snow", place: "only" }]);
  // The break: a line about it every single day, never the same one, the first and the last day said.
  const ofBreak = DAYS.filter(date => date >= "2026-12-19" && date <= "2027-01-03").map(date => shows.get(date).lines.map(line => line.text).filter(line => inList("BREAK_LINES.winter", line) || inList("DAY_OFF_IDEAS", line)));
  assert.ok(ofBreak.every(lines => lines.length === 2), JSON.stringify(ofBreak));
  assert.equal(new Set(ofBreak.flat()).size, 32);
  assert.ok(inList("BREAK_LINES.winter.first", ofBreak[0][0]) && inList("BREAK_LINES.winter.last", ofBreak.at(-1)[0]));
  console.log(`60 days: ${Math.round(lines60 / 60)} lines a show, the closest any of ours came back: ${closest} days`);

  // Turns are fair between the kids.
  const times = Object.fromEntries(KIDS.map(kid => [kid.name, [...shows.values()].filter(({ lines }) => lines.some(line => inList("SHOUT_OPENS", line.text) && line.text.includes(kid.name))).length]));
  assert.equal(new Set(Object.values(times)).size, 1, JSON.stringify(times));
}

// ── The same thing from two places is one thing ──
{
  const date = "2027-01-20";
  const base = dayInput(date);
  const alter = (summary, rest = {}) => show.newsShow(newsFacts({ ...base, ...rest, summary: { ...base.summary, ...summary } })).lines.map(line => line.text).join("\n");
  const count = (all, word) => (all.match(new RegExp(word, "gi")) ?? []).length;
  const cal = events => ({ calendar: { ...base.summary.calendar, events } });
  const twice = alter(cal([event("Hockey game", `${date}T18:00:00`, ["3"])]), { items: [{ kind: "local", text: ["Mia has a hockey game tonight at 6."] }] });
  assert.equal(count(twice, "hockey game"), 1, twice);
  const other = alter(cal([event("Hockey game", `${date}T18:00:00`, ["3"])]), { items: [{ kind: "local", text: ["The high school hockey game is on Friday."] }] });
  assert.equal(count(other, "hockey game"), 2, other);
  const party = alter({ ...cal([event("Leo's birthday", date, ["4"]), event("Leo's birthday party", `${date}T17:00:00`, ["4"])]), occasions: [{ id: "o", kind: "birthday", text: "Leo turns 8 today!", daysAway: 0, names: ["Leo"] }], countdowns: [{ id: "c", name: "Leo's birthday", date, daysLeft: 0, emoji: null, source: "countdown" }] });
  assert.ok(count(party, "birthday") + count(party, "is 8 today") <= 1 && /party is at 5 PM/.test(party), party);
  const beach = alter({ ...cal([event("Beach day", date, ["0"])]), countdowns: [{ id: "c", name: "Beach day", date, daysLeft: 0, emoji: null, source: "countdown" }] });
  assert.equal(count(beach, "beach day"), 1, beach);
  // Two kids, one reminder.
  const both = alter({ reminders: ["Mia", "Leo"].map(personName => ({ title: "Gym shoes", personName, doneToday: false })) });
  assert.equal(count(both, "gym shoes"), 1, both);
  assert.match(both, /Mia and Leo|Leo and Mia/);
}

// ── When it isn't certain two things are the same, both are said (review of PR #332) ──
{
  const date = "2027-01-20"; // a Wednesday
  const tomorrow = add(date, 1);
  const base = dayInput(date);
  const at = (day, time) => `${day}T${time}:00`;
  const told = (events, summary = {}, rest = {}) => {
    const facts = newsFacts({ ...base, ...rest, summary: { ...base.summary, reminders: [], upForGrabs: [], countdowns: [], calendar: { ...base.summary.calendar, events }, ...summary } });
    return { facts, all: show.newsShow(facts).lines.map(line => line.text).join("\n") };
  };
  const has = (all, ...patterns) => { for (const pattern of patterns) assert.match(all, pattern, all); };
  const birthday = (who, daysAway, age = 8) => ({ id: `${who}${daysAway}`, kind: "birthday", text: `${who} turns ${age} ${daysAway ? "tomorrow" : "today"}!`, daysAway, names: [who] });
  const countdown = (name, daysLeft) => ({ id: name + daysLeft, name, date, daysLeft, emoji: null, source: "countdown" });
  const item = (text, kind = "local", more = {}) => ({ kind, text: [text], ...more });

  // 1. The same kind of thing for two kids.
  has(told([event("Picture day", date, ["3"]), event("Picture day", tomorrow, ["4"])]).all, /Today is picture day for Mia!/, /tomorrow: Picture day for Leo/);
  has(told([event("Mia's birthday", date, ["3"]), event("Leo's birthday", tomorrow, ["4"])]).all, /today for Mia: Birthday/, /Birthday for Leo/);
  const same = told([event("Mia's birthday", date, ["3"]), event("Leo's birthday", date, ["4"])]);
  has(same.all, /Mia/, /Leo/);
  has(told([event("Art camp", date, ["3"]), event("Art camp", tomorrow, ["4", "5"])]).all, /for Mia: Art camp/, /Art camp for Leo and Zuri/);
  assert.equal(told([event("Art camp", date, ["3"]), event("Art camp", tomorrow, ["3"])]).facts.tomorrow.length, 0, "its second day");
  has(told([], { countdowns: [countdown("Mia's camp", 3), countdown("Leo's camp", 6)] }).all, /Mia's camp/, /Leo's camp/);
  has(told([], { countdowns: [countdown("Summer camp", 3), countdown("Summer camp", 6)] }).all, /3 days/, /6 days/);

  // 2. A timed one goes only when its own time is in the bulletin.
  has(told([event("Mia's birthday party", at(date, "14:00"), ["3"]), event("Mia's birthday party", at(date, "18:00"), ["3"])], { occasions: [birthday("Mia", 0)] }).all, /The party is at 2 PM!/, /Mia: Birthday party, at 6 PM/);
  has(told([event("Grandpa's birthday", date, ["0"]), event("Grandpa's birthday party", at(date, "17:00"), ["0"])]).all, /All day today for the whole family: Grandpa's birthday!/, /Grandpa's birthday party, at 5 PM/);
  for (const occasions of [[], [birthday("Mia", 0)]]) has(told([event("Mia's birthday", date, ["3"]), event("Mia's birthday bowling", at(date, "17:00"), ["3"])], { occasions }).all, /[Bb]irthday bowling, at 5 PM/);
  // More birthdays than the bulletin has room for.
  const many = told([event("Zuri's birthday party", at(date, "17:00"), ["5"])], { occasions: ["Dana", "Pat", "Mia", "Zuri"].map(who => birthday(who, 0)) });
  has(many.all, /Zuri: Birthday party, at 5 PM/);

  // 3. The party's own day, and only the kid's own party.
  has(told([event("Mia's birthday party", at(date, "14:00"), ["3"])], { occasions: [birthday("Mia", 1)] }).all, /Mia will be 8 tomorrow! The party is today at 2 PM!/);
  has(told([event("Mia's birthday party", at(tomorrow, "14:00"), ["3"])], { occasions: [birthday("Mia", 1)] }).all, /Mia will be 8 tomorrow! The party is tomorrow at 2 PM!/);
  for (const [title, who] of [["Birthday party", ["3"]], ["Leo's birthday party", ["3", "4"]], ["Mia's birthday party", ["4"]]]) {
    const { all, facts } = told([event(title, at(date, "14:00"), who)], { occasions: [birthday("Mia", 0)] });
    assert.doesNotMatch(all, /The party is/, title);
    assert.equal(facts.today.length, 1, title);
    has(all, /2 PM/);
  }

  // 4. What was sent in goes only when the calendar says all of it.
  const game = [event("Hockey game", at(date, "18:00"), ["3"])];
  for (const [text, stays] of [["Mia has a hockey game tonight at 6.", false], ["Mia has a hockey game today.", false], ["The varsity hockey team won its game 4 to 2.", true], ["Mia has a hockey game.", true], ["There is a hockey game tonight at 6.", true],
    ["Leo has a hockey game tonight at 6.", true], ["Mia has a hockey game tonight at 7.", true], ["Mia has a hockey game this morning.", true], ["Mia has a hockey game tomorrow.", true], ["Mia has a hockey game tonight at the new rink.", true]]) {
    assert.equal(told(game, {}, { items: [item(text)] }).facts.items.length, stays ? 1 : 0, text);
  }
  for (const kind of ["score", "team"]) assert.equal(told(game, {}, { items: [item("Mia has a hockey game tonight at 6.", kind)] }).facts.items.length, 1, kind);
  const night = [event("Family movie night", at(date, "19:00"), ["0"])];
  assert.equal(told(night, {}, { items: [item("The whole family has movie night tonight at 7.")] }).facts.items.length, 0);
  assert.equal(told(night, {}, { items: [item("The library has a movie night tonight at 7.")] }).facts.items.length, 1);
  const twins = [item("They played a great game.", "score", { kid: "Mia", outcome: "win" }), item("They played a great game.", "score", { kid: "Leo", outcome: "win" })];
  assert.equal(told([], {}, { items: twins }).facts.items.length, 2, "two kids' results in the same words");
  // The team's game keeps its time unless what was sent in has it.
  const wolves = { teamShort: "Wolves", sport: "basketball", startsAt: new Date(at(date, "19:00")).toISOString() };
  assert.ok(told([], { game: wolves }, { items: [item("The Wolves play a big one tonight.", "team")] }).facts.game);
  assert.equal(told([], { game: wolves }, { items: [item("The Wolves play tonight at 7.", "team")] }).facts.game, null);

  // 5. Another school change isn't the one the show says.
  const days = [{ date: add(date, 2), kind: "off", time: null, delayMinutes: null }];
  const school = { ...base.summary.school, days };
  for (const [text, stays] of [["There's no school on Friday.", false], ["There is a late start on Friday.", true], ["No school on Monday.", true], ["The middle school has no school on Friday.", true], ["Early release tomorrow.", true], ["No school this month on two Mondays.", true]]) {
    assert.equal(told([], { school }, { items: [item(text, "school")] }).facts.items.length, stays ? 1 : 0, text);
  }
  const late = { ...school, days: [{ date, kind: "late", time: null, delayMinutes: 120 }] };
  assert.equal(told([], { school: late }, { items: [item("There's a late start today.", "school")] }).facts.items.length, 0);
  assert.equal(told([], { school: late }, { items: [item("There's an early release today.", "school")] }).facts.items.length, 1);
  assert.deepEqual(told([], { school, countdowns: [countdown("No school", 2), countdown("Winter break", 5)] }).facts.countdowns.map(entry => entry.name), ["Winter break"]);

  // 6. A holiday's greeting is its countdown's last day.
  for (const [greeting, name] of [["Merry Christmas!", "Christmas"], ["Happy Valentine's Day!", "Valentine's Day"], ["Happy Thanksgiving!", "Thanksgiving"]]) {
    const holiday = { occasions: [{ id: "h", kind: "holiday", text: greeting, daysAway: 0, names: [] }] };
    assert.deepEqual(told([], { ...holiday, countdowns: [countdown(name, 0)] }).facts.countdowns, [], name);
    assert.equal(told([], { ...holiday, countdowns: [countdown(`${name} party`, 0)] }).facts.countdowns.length, 1, `${name} party`);
  }

  // Three kids and a few titles, over and over: every event is still there, with its kid, day and time.
  let seed = 7;
  const pick = n => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0, Math.floor((seed / 4294967296) * n));
  const titles = ["Picture day", "Art camp", "Hockey game", "Birthday party", "Library book day", "Field trip"];
  let checked = 0;
  for (let round = 0; round < 3_000; round++) {
    const events = Array.from({ length: 2 + pick(5) }, () => {
      const day = pick(2) ? tomorrow : date;
      const kid = KIDS[pick(3)];
      const title = pick(4) ? titles[pick(titles.length)] : `${KIDS[pick(3)].name}'s birthday${pick(2) ? " party" : ""}`;
      return event(title, pick(2) ? at(day, `${9 + pick(9)}:00`.padStart(5, "0")) : day, [kid.id]);
    });
    const occasions = KIDS.filter(() => pick(4) === 0).map(kid => birthday(kid.name, pick(2)));
    const items = pick(2) ? [item(`${KIDS[pick(3)].name} has a hockey game today at ${1 + pick(8)}.`)] : [];
    const { facts } = told(events, { occasions }, { items });
    const said = facts.occasions.map(entry => entry.text).join(" ");
    for (const raw of events) {
      const [kid, isToday] = [raw.people[0].name, raw.allDay ? raw.start === date : raw.start.slice(0, 10) === new Date(at(date, "12:00")).toISOString().slice(0, 10)];
      const own = new RegExp(`^${kid}'s `);
      const title = raw.title.replace(own, "").toLowerCase();
      const hour = raw.allDay ? null : new Date(raw.start).getHours();
      const time = hour === null ? null : hour === 12 ? "noon" : `${hour % 12 || 12} ${hour < 12 ? "AM" : "PM"}`;
      const kept = list => list.some(entry => entry.who.includes(kid) && entry.title.toLowerCase() === title && entry.time === time);
      const party = own.test(raw.title) && time && /party$/.test(raw.title) && facts.occasions.some(entry => entry.birthday === kid && entry.text.endsWith(`The party is ${isToday ? (entry.daysAway ? "today " : "") : "tomorrow "}at ${time}!`));
      const day = own.test(raw.title) && !time && /birthday$/.test(raw.title) && facts.occasions.some(entry => entry.birthday === kid && entry.daysAway === (isToday ? 0 : 1));
      const again = !isToday && !time && kept(facts.today);
      assert.ok(kept(isToday ? facts.today : facts.tomorrow) || party || day || again, `${raw.title} for ${kid}, ${isToday ? "today" : "tomorrow"} ${time}: ${said} ${JSON.stringify([facts.today, facts.tomorrow])}`);
      checked++;
    }
    for (const sent of items) {
      const [, kid, hour] = /^(\w+).* at (\d)/.exec(sent.text[0]);
      assert.ok(facts.items.length === 1 || facts.today.some(entry => entry.title === "Hockey game" && entry.who.includes(kid) && entry.time === `${hour} PM`), sent.text[0]);
    }
  }
  console.log(`${checked} events for three kids: every one still said`);
}

// ── Without a reason, or a school calendar, nothing is claimed ──
{
  const date = "2027-01-18";
  const base = dayInput(date);
  const bare = extra => newsFacts({ ...base, summary: { ...base.summary, ...extra } });
  const days = [{ date, kind: "off", time: null, delayMinutes: null }];
  assert.deepEqual(bare({ school: { ...base.summary.school, days } }).dayOff, { reason: null, place: "last" });
  const none = bare({ school: { recess: null } });
  assert.deepEqual(none.dayOff, { reason: null, place: null });
  for (let i = 0; i < 40; i++) assert.ok(show.newsShow({ ...none, date: add(date, i) }).lines.some(line => daysOff.ANY_DAY_OFF.includes(line.text)));
  assert.equal(bare({ school: { recess: null }, calendar: { ...base.summary.calendar, events: [event("Winter break", date, ["0"])] } }).dayOff.reason, "winter", "the family calendar's own words");
}

// ── Why there's no school: the fixed words, the same rules on the server ──
{
  for (const [title, reason] of Object.entries({
    "Winter Break - No School": "winter", "Christmas Vacation": "winter", "Spring Break": "spring", "Thanksgiving Break": "break", "Mid-Winter Break": "break", "MEA Break": null, "No School": null, "No School - Teacher Workshop": "teacher", "Staff Development Day - No School": "teacher",
    "PD Day": "teacher", "Labor Day - No School": "holiday", "MLK Day, No School": null, "Martin Luther King Jr. Day": "holiday", "Snow Day": "snow", "Snow makeup day": null, "Snow day if needed": null, "Snow Day (built-in)": null, "Built-in snow day": null, "Snow day makeup": null, "Potential snow day": null, "Snow day?": null, "Presidents' Day (snow day if needed)": "holiday", "Snow Day - No School": "snow", "Spring Holiday": "holiday", "Spring Holidays": "spring", "Winter Holiday Break": "winter", "No School: Conferences": null, "Summer Vacation": "summer",
  })) if (title !== "MLK Day, No School") assert.equal(dayOffReason(title), reason, title);
  assert.equal(dayOffReason("MLK Day, No School"), "holiday");
  // A day kept in case of snow is a school day (buses, routines and the news all ask isSchoolDay).
  const school = title => isSchoolDay("2027-02-10", [{ title, start: "2027-02-10", end: "2027-02-11", allDay: true }], null);
  for (const title of ["Snow Day if needed", "Snow Day (if needed)", "Possible Snow Day", "Potential Snow Day", "Snow Day?", "Snow Make-up Day if needed", "Snow Day Makeup", "E-Learning Day if needed", "Weather Day (as needed)"]) assert.equal(school(title), true, title);
  for (const title of ["Snow Day", "Snow Day - No School", "No School - Snow Day if needed", "No School (snow make-up day if needed)", "Winter Break (snow day if needed)", "Built-in Snow Day", "Snow Day: email your teacher if you have questions", "E-Learning Day"]) assert.equal(school(title), false, title);
  const body = (path, name = "dayOffReason") => { const source = readFileSync(new URL(path, import.meta.url), "utf8"); const at = source.indexOf(`export function ${name}`); return source.slice(at, source.indexOf("\n}\n", at)); };
  assert.equal(body("../src/components/kiosk/kioskSchool.ts"), body("../../api-server/src/lib/schoolCalendar.ts"));
  assert.equal(body("../src/components/kiosk/kioskSchool.ts", "saysDayOff"), body("../../api-server/src/lib/schoolCalendar.ts", "saysDayOff"));
}

if (process.env.NEWS_SAMPLES) {
  const NAMES = { host: "PENNY", cohost: "WALT", rookie: "BO" };
  for (const [name, date] of [["School day", "2027-01-12"], ["First day of winter break", "2026-12-19"], ["Middle of winter break", "2026-12-29"], ["Last day of winter break", "2027-01-03"], ["Snow day", "2027-02-03"]]) {
    const { lines } = shows.get(date);
    console.log(`\n## ${name} (${new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" })}; ${lines.length} lines, about ${Math.round(show.newsSeconds(lines))} seconds)\n`);
    for (const line of lines) console.log(`- **${NAMES[line.role]}:** ${line.text}`);
  }
}
console.log("family news freshness tests passed");
