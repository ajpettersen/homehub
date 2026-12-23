// Which hype cheers the wall screen says on a given day (lib/voiceCheerSeason.ts):
// a holiday's set in its window, else the household's teams' sports in season
// (taking turns), else the general set. A fixed rule by the local date.
import assert from "node:assert/strict";
import { DEFAULT_TEAMS, holidaysIn, type TickerTeam } from "../src/lib/kioskTicker";
import { HOLIDAY_CHEERS, holidayCheerSet, hypeCheerSets, sportsCheerSets } from "../src/lib/voiceCheerSeason";
import { HYPE_CHEER_SETS, isHypeCheerSet } from "../src/lib/voiceCheers";

const team = (league: string, id: string, name: string): TickerTeam => ({ league, id, name });
const vikings = team("nfl", "16", "Minnesota Vikings");
const wild = team("nhl", "30", "Minnesota Wild");
const twins = team("mlb", "9", "Minnesota Twins");
const wolves = team("nba", "16", "Minnesota Timberwolves");
const gophersFootball = team("college-football", "135", "Minnesota Golden Gophers");
const packers = team("nfl", "9", "Green Bay Packers");
const sets = (today: string, teams: readonly TickerTeam[] = DEFAULT_TEAMS, sports = true) => hypeCheerSets({ today, teams, sports });

// The coordinator's four cases.
assert.deepEqual(sets("2026-12-25"), ["christmas"], "Christmas Day");
assert.deepEqual(sets("2026-12-10", [vikings, wild]), ["football-skol", "hockey"], "December: Vikings and Wild, taking turns");
assert.deepEqual(sets("2026-07-14", [twins]), ["baseball"], "July: the Twins");
assert.deepEqual(sets("2026-07-14", []), ["general"], "no teams: general");

// Holidays win over sports, in their window only.
assert.deepEqual(sets("2026-12-20", [vikings, wild]), ["christmas"], "five days before Christmas");
assert.deepEqual(sets("2026-12-19", [vikings, wild]), ["football-skol", "hockey"], "six days before: still football season");
assert.deepEqual(sets("2026-12-26", [vikings]), ["football-skol"], "the day after: back to football");
assert.deepEqual(sets("2026-12-31"), ["new-year"], "New Year's Eve");
assert.deepEqual(sets("2027-01-01"), ["new-year"]);
assert.deepEqual(sets("2026-11-26"), ["thanksgiving"], "Thanksgiving 2026 is the 26th");
assert.deepEqual(sets("2026-11-24"), ["thanksgiving"]);
assert.deepEqual(sets("2026-11-23")[0], "football-skol");
assert.deepEqual(sets("2026-10-27"), ["halloween"]);
assert.deepEqual(sets("2026-10-26")[0], "football-skol");
assert.deepEqual(sets("2026-07-04", [twins]), ["fourth-of-july"]);
assert.deepEqual(sets("2026-07-01", [twins]), ["baseball"]);
assert.deepEqual(sets("2026-02-13", []), ["valentines"]);
assert.deepEqual(sets("2026-03-17", []), ["st-patricks"]);
assert.deepEqual(sets("2026-03-16", []), ["general"]);
assert.deepEqual(sets("2027-03-28", []), ["easter"], "Easter 2027");
assert.deepEqual(sets("2027-03-27", []), ["easter"]);
// Mother's Day and Father's Day have no set of their own.
const mothersDay = holidaysIn(2026).find(day => day.name === "Mother's Day")!.date;
assert.equal(holidayCheerSet(mothersDay), null);
// Every holiday rule names a holiday HomeHub knows and a set that exists.
const known = new Set(holidaysIn(2026).map(day => day.name));
for (const [name, rule] of Object.entries(HOLIDAY_CHEERS)) {
  assert.ok(known.has(name), `${name} is one of holidaysIn's`);
  assert.ok(isHypeCheerSet(rule.set) && rule.set in HYPE_CHEER_SETS);
  assert.ok(rule.daysBefore >= 0 && rule.daysBefore <= 7);
}

// Sports: the teams' order, one set per sport; "Skol" only with the Vikings while the NFL plays.
assert.deepEqual(sets("2026-12-10"), ["football-skol", "hockey", "basketball"], "the default Minnesota teams in December");
assert.deepEqual(sets("2026-12-10", [packers, wild]), ["football", "hockey"], "another NFL team: plain football words");
assert.deepEqual(sets("2026-12-10", [gophersFootball]), ["football"], "college football alone");
assert.deepEqual(sets("2026-12-10", [gophersFootball, vikings]), ["football-skol"], "one football set, with Skol");
assert.deepEqual(sportsCheerSets("2026-08-20", [vikings, gophersFootball]), ["football"], "August: college football only, no Skol yet");
assert.deepEqual(sets("2026-07-14", [vikings]), ["general"], "the Vikings in July: nothing in season");
assert.deepEqual(sets("2026-05-12", [twins, wild, wolves]), ["baseball", "hockey", "basketball"], "May: three at once");
assert.deepEqual(sets("2026-12-10", [vikings, wild], false), ["general"], "the Sports switch off: no sports");
assert.deepEqual(sets("2026-12-25", [vikings], false), ["christmas"], "holidays still with sports off");
// Unknown leagues and bad dates fall back quietly.
assert.deepEqual(sets("2026-12-10", [team("cricket", "1", "Somebody")]), ["general"]);
assert.deepEqual(sets("not a date", [vikings]), ["general"]);
assert.deepEqual(sets("2026-13-45", [vikings]), ["general"]);

console.log("voice cheer season tests passed");
