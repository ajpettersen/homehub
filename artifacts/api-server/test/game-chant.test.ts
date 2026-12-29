import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import {
  LEAGUE_SPORT,
  TEAM_ALIASES,
  gameChantOn,
  gameShaped,
  gameToday,
  normalizeTitle,
  teamMatcher,
  teamWords,
  type FamilyEventLike,
} from "../src/lib/gameChant";
import { getGameScheduleCalendar, getKioskCalendar, parseCalendarEvents } from "../src/lib/kioskFeeds";
import {
  CALENDAR_KINDS,
  calendarKind,
  createCalendarSorter,
  eventSortKey,
  eventsForScreen,
  isGameSchedule,
  withoutGameSchedules,
  type SortStore,
  type SortingClient,
  type StoredSort,
} from "../src/lib/calendarSorting";
// The wall screen's own rules (pure), so a whole day of server answers can be run past them.
import {
  chantGame, chantMemoryAfter, chantSaid, chantWindow, chantedLately, readChantMemory,
} from "../../home-hub-web/src/lib/kioskGameChant.ts";

// The game-time chant (lib/gameChant.ts) and the "Game schedule" calendar label. Nothing here
// fetches anything: the Calendar Labs-shaped schedule is a made-up fixture.

const MINNESOTA = [
  { league: "nfl", id: "16", name: "Minnesota Vikings" },
  { league: "nhl", id: "30", name: "Minnesota Wild" },
  { league: "mlb", id: "9", name: "Minnesota Twins" },
  { league: "nba", id: "16", name: "Minnesota Timberwolves" },
  { league: "wnba", id: "8", name: "Minnesota Lynx" },
  { league: "college-football", id: "135", name: "Minnesota Golden Gophers" },
  { league: "mens-college-basketball", id: "135", name: "Minnesota Golden Gophers" },
  { league: "womens-college-basketball", id: "135", name: "Minnesota Golden Gophers" },
];
const match = teamMatcher(MINNESOTA)!;
const who = (title: string) => {
  const found = match(title);
  return found ? `${found.short}/${found.sport}` : null;
};

// ---------------------------------------------------------------------------
// The alias table: every name finds its team, as whole words.
{
  for (const entry of TEAM_ALIASES) {
    const words = teamWords(entry.names[0]);
    assert.ok(words, entry.names[0]);
    assert.equal(words.short, entry.short, `${entry.names[0]} is called ${entry.short}`);
    const only = teamMatcher([{ league: "nba", name: entry.names[0] }])!;
    for (const name of entry.names) {
      assert.equal(only(`${name} vs Chicago Bulls`)?.short, entry.short, `${name} names ${entry.short}`);
      assert.equal(only(`Watch ${name} at Grandpa's`)?.short, entry.short, `${name} anywhere in a title`);
    }
    for (const nickname of entry.common ?? []) {
      assert.equal(only(`${nickname} vs Chicago`)?.short, entry.short, `${nickname} facing someone`);
      assert.equal(only(`${nickname} game`)?.short, entry.short, `${nickname} game`);
      assert.equal(only(nickname)?.short, entry.short, `just "${nickname}"`);
      assert.equal(only(`Dinner with the ${nickname} family`), null, `"${nickname}" as an everyday word isn't a game`);
    }
  }
  assert.deepEqual(Object.keys(LEAGUE_SPORT).filter(league => !["mls", "nwsl"].includes(league)).sort(),
    ["college-football", "mens-college-basketball", "mlb", "nba", "nfl", "nhl", "wnba", "womens-college-basketball"],
    "every Settings league has a sport");
}

// Calendar Labs titles: full names, home and away, either order; always the household's team.
{
  assert.equal(who("Minnesota Timberwolves vs Los Angeles Lakers"), "Wolves/basketball");
  assert.equal(who("Minnesota Timberwolves at Denver Nuggets"), "Wolves/basketball");
  assert.equal(who("Golden State Warriors vs Minnesota Timberwolves"), "Wolves/basketball");
  assert.equal(who("Minnesota Timberwolves @ Oklahoma City Thunder"), "Wolves/basketball");
  assert.equal(who("Minnesota Wild vs. Chicago Blackhawks"), "Wild/hockey");
  assert.equal(who("Detroit Lions at Minnesota Vikings"), "Vikings/football");
  assert.equal(who("Minnesota Twins vs New York Yankees"), "Twins/baseball");
  assert.equal(who("Minnesota Lynx vs Las Vegas Aces"), "Lynx/basketball");
  // The opponent is never the household's team, even one HomeHub knows by name.
  assert.equal(who("Los Angeles Lakers vs Utah Jazz"), null);
  assert.equal(who("Chicago Blackhawks at Dallas Stars"), null);
}

// Family calendars: nicknames, loose wording, emoji and punctuation.
{
  assert.equal(who("Wolves vs Lakers"), "Wolves/basketball");
  assert.equal(who("🏀 Wolves vs. Lakers!"), "Wolves/basketball");
  assert.equal(who("T-Wolves @ Suns"), "Wolves/basketball");
  assert.equal(who("Timberwolves watch party"), "Wolves/basketball");
  assert.equal(who("Wild game"), "Wild/hockey");
  assert.equal(who("Wild – Kings"), "Wild/hockey", "a spaced dash is versus");
  assert.equal(who("Kings @ Wild"), "Wild/hockey");
  assert.equal(who("Watch the Wild"), "Wild/hockey");
  assert.equal(who("Twins"), "Twins/baseball");
  assert.equal(who("Go Twins!"), "Twins/baseball");
  assert.equal(who("Vikings"), "Vikings/football");
  assert.equal(who("Vikes game at Grandma's"), "Vikings/football");
  assert.equal(who("Lynx"), "Lynx/basketball");
}

// Whole words only, and everyday phrases and kids' teams are not games.
{
  for (const title of [
    "Wildlife center visit", "Twinsburg trip", "Wolverine exhibit", "Lynxwood open house",
    "Buffalo Wild Wings with the cousins", "Wild rice soup supper", "Wild game dinner at church",
    "Twins birthday party", "Dinner at Wolves Den Pizza", "Visit the twins", "Wild Kratts live",
    "Wild 10U practice", "Squirt B: Wild vs Edina", "Wolves draft party", "Vikings training camp",
    "Twins parade", "Peewee Gophers vs Eagan", "Read Where the Wild Things Are",
  ]) assert.equal(who(title), null, title);
  // "Wild Card" is the NFL's: the Vikings, not the Wild.
  assert.equal(who("NFC Wild Card: Vikings at Rams"), "Vikings/football");
  assert.equal(normalizeTitle("Wild's game – Kings @ home!"), "wild game vs kings @ home");
  assert.ok(gameShaped("wild vs kings", "wild") && !gameShaped("wild rice soup", "wild"));
}

// One team in several leagues: the sport the title names, else a plain game.
{
  assert.equal(who("Gophers football vs Iowa"), "Gophers/football");
  assert.equal(who("Gophers women's basketball"), "Gophers/basketball");
  assert.equal(who("Minnesota Golden Gophers vs Iowa Hawkeyes"), "Gophers/other");
  assert.equal(who("Gophers hockey"), "Gophers/other", "not one of the household's Gophers leagues");
}

// Teams HomeHub has no aliases for: the whole name anywhere, the nickname only where it's plainly a game.
{
  assert.equal(teamWords("Boston Red Sox")?.short, "Red Sox");
  assert.equal(teamWords("Portland Trail Blazers")?.short, "Trail Blazers");
  assert.equal(teamWords("Golden State Warriors")?.short, "Warriors");
  assert.equal(teamWords("Vegas Golden Knights")?.short, "Golden Knights");
  assert.equal(teamWords("Green Bay Packers")?.short, "Packers");
  const packers = teamMatcher([{ league: "nfl", name: "Green Bay Packers" }])!;
  assert.deepEqual(packers("Packers game"), { short: "Packers", sport: "football", order: 0 });
  assert.equal(packers("Green Bay Packers at Chicago Bears")?.short, "Packers");
  assert.equal(packers("Packers fan club meeting"), null);
  // Both teams the household's: the one listed first in Settings wins; a full name beats a common word.
  const both = teamMatcher([{ league: "nfl", name: "Minnesota Vikings" }, { league: "nfl", name: "Green Bay Packers" }])!;
  assert.equal(both("Green Bay Packers at Minnesota Vikings")?.short, "Vikings");
  const reversed = teamMatcher([{ league: "nfl", name: "Green Bay Packers" }, { league: "nfl", name: "Minnesota Vikings" }])!;
  assert.equal(reversed("Green Bay Packers at Minnesota Vikings")?.short, "Packers");
  const wildFirst = teamMatcher([{ league: "nhl", name: "Minnesota Wild" }, { league: "nfl", name: "Minnesota Vikings" }])!;
  assert.equal(wildFirst("Wild vs Vikings Legends")?.short, "Vikings", "a team-only name beats an everyday word");
  assert.equal(teamMatcher([]), null, "no teams, no matcher");
}

// On while the Sports switch is and a team is set.
{
  assert.equal(gameChantOn({ kinds: { sports: true }, teams: MINNESOTA }), true);
  assert.equal(gameChantOn({ kinds: {}, teams: MINNESOTA }), true, "the switch is on unless turned off");
  assert.equal(gameChantOn({ kinds: { sports: false }, teams: MINNESOTA }), false);
  assert.equal(gameChantOn({ kinds: { sports: true }, teams: [] }), false);
  assert.equal(gameChantOn(null), false);
}

// ---------------------------------------------------------------------------
// Today's next game, only when home.
const ZONE = "America/Chicago";
const at = (local: string) => new Date(`${local}-06:00`).toISOString(); // December: CST
const timed = (title: string, start: string, end: string | null, kind: "family" | "work" = "family"): FamilyEventLike =>
  ({ title, start: at(start), end: end ? at(end) : null, allDay: false, kind });
const NOW = new Date(at("2026-12-23T18:00:00"));
const game = (family: FamilyEventLike[], schedules: FamilyEventLike[] = [], now = NOW) =>
  gameToday({ teams: MINNESOTA, family, schedules, now, timeZone: ZONE });

{
  const wolves = timed("Wolves vs Lakers", "2026-12-23T19:00:00", "2026-12-23T21:30:00");
  assert.deepEqual(game([wolves]), { teamShort: "Wolves", sport: "basketball", startsAt: at("2026-12-23T19:00:00") });
  // Only what the screen needs: no title, opponent, calendar or link.
  const sent = game([{ ...wolves, title: "Wolves vs Lakers (tickets https://example.test/t, section 104)" }]);
  assert.deepEqual(Object.keys(sent ?? {}).sort(), ["sport", "startsAt", "teamShort"]);
  assert.ok(!/lakers|tickets|example|104/i.test(JSON.stringify(sent)), "nothing from the title but the team's short name");

  assert.equal(game([{ title: "Wild game", start: "2026-12-23", end: "2026-12-24", allDay: true, kind: "family" }]), null, "all-day: no time to chant at");
  assert.equal(game([timed("Twins vs Yankees", "2026-12-23T18:30:00", null, "work")]), null, "work events are ignored");
  assert.equal(game([timed("Wolves vs Lakers", "2026-12-23T17:00:00", null)]), null, "already started");
  assert.equal(game([timed("Wolves vs Lakers", "2026-12-24T19:00:00", null)]), null, "tomorrow isn't today");
  assert.equal(game([timed("Wolves vs Lakers", "2026-12-23T23:30:00", null)])?.teamShort, "Wolves", "late tonight is still today");
  assert.equal(game([timed("Wolves vs Lakers", "2026-12-24T00:30:00", null)]), null, "after midnight is tomorrow in the household's zone");

  // The next one today; then the one after once it starts.
  const wild = timed("Wild vs Kings", "2026-12-23T20:00:00", "2026-12-23T22:30:00");
  assert.equal(game([wild, wolves])?.teamShort, "Wolves");
  assert.equal(game([wild, wolves], [], new Date(at("2026-12-23T19:00:00")))?.teamShort, "Wild");
  assert.equal(game([wild, wolves], [], new Date(at("2026-12-23T20:00:00"))), null);
  // Two at the same time: the team listed first in Settings.
  assert.equal(game([timed("Wolves vs Lakers", "2026-12-23T20:00:00", null), wild])?.teamShort, "Wild");

  // Only when home: another family event covering the start skips that game.
  const practice = timed("Holden hockey practice", "2026-12-23T18:30:00", "2026-12-23T20:00:00");
  assert.equal(game([practice, wolves]), null, "out at the start");
  assert.equal(game([practice, wolves, timed("Wild vs Kings", "2026-12-23T20:30:00", null)])?.teamShort, "Wild", "home again for the next one");
  assert.equal(game([timed("Dinner out", "2026-12-23T17:00:00", "2026-12-23T19:00:00"), wolves])?.teamShort, "Wolves", "ending at the start isn't covering it");
  assert.equal(game([timed("Client dinner", "2026-12-23T18:30:00", "2026-12-23T21:00:00", "work"), wolves])?.teamShort, "Wolves", "a work event never counts as out");
  assert.equal(game([{ title: "Christmas break", start: "2026-12-21", end: "2027-01-04", allDay: true, kind: "family" }, wolves])?.teamShort, "Wolves", "all-day events never count as out");
  assert.equal(game([timed("Reminder: trash", "2026-12-23T19:00:00", null), wolves])?.teamShort, "Wolves", "an event with no end covers nothing");
  assert.equal(game([timed("Wolves watch party", "2026-12-23T18:30:00", "2026-12-23T22:00:00")], [timed("Minnesota Timberwolves vs Los Angeles Lakers", "2026-12-23T19:00:00", "2026-12-23T21:30:00")])?.startsAt,
    at("2026-12-23T19:00:00"), "a game is never the event that keeps us out; the same game twice is one, at the schedule's time");

  // A game schedule's games count, a game schedule never keeps us out, and a copy on the family calendar is the same game.
  const scheduled = timed("Minnesota Timberwolves vs Los Angeles Lakers", "2026-12-23T19:00:00", "2026-12-23T21:30:00");
  assert.equal(game([], [scheduled])?.teamShort, "Wolves");
  assert.equal(game([], [timed("Minnesota Wild at Dallas Stars", "2026-12-23T18:30:00", "2026-12-23T21:00:00"), scheduled])?.teamShort, "Wild",
    "the earlier game; and one schedule game never makes the family out for another");
  assert.equal(game([timed("Wolves game", "2026-12-23T18:45:00", null)], [scheduled])?.startsAt, at("2026-12-23T19:00:00"), "the schedule's time wins for the same game");
  assert.equal(game([practice], [scheduled]), null, "out at the start of a scheduled game too");
  assert.equal(gameToday({ teams: [], family: [wolves], schedules: [scheduled], now: NOW, timeZone: ZONE }), null, "no teams, no game");
}

// "Skol!" (the game hype's last word) only for a Vikings football game while the NFL is in season by the
// household's month: the same rule as the hype cheers' (lib/voiceCheerSeason.ts), sent as one flag.
{
  const vikings = timed("Vikings vs Packers", "2026-12-23T19:00:00", "2026-12-23T22:00:00");
  assert.deepEqual(game([vikings]), { teamShort: "Vikings", sport: "football", startsAt: at("2026-12-23T19:00:00"), skol: true });
  assert.deepEqual(game([], [timed("Minnesota Vikings at Detroit Lions", "2026-12-23T19:00:00", null)])?.skol, true, "from a game schedule too");
  // August (preseason) isn't one of the NFL's months; the household's month counts, not the server's.
  const august = (local: string) => new Date(`${local}-05:00`).toISOString(); // CDT
  const preseason = gameToday({
    teams: MINNESOTA, schedules: [], timeZone: ZONE, now: new Date(august("2026-08-20T12:00:00")),
    family: [{ title: "Vikings vs Broncos", start: august("2026-08-20T19:00:00"), end: null, allDay: false, kind: "family" }],
  });
  assert.equal(preseason?.teamShort, "Vikings");
  assert.equal(preseason?.skol, undefined, "not out of season");
  // 11:30 PM on August 31st in Minneapolis is already September 1st in UTC: still August at home.
  const lastNight = gameToday({
    teams: MINNESOTA, schedules: [], timeZone: ZONE, now: new Date(august("2026-08-31T22:00:00")),
    family: [{ title: "Vikings vs Broncos", start: august("2026-08-31T23:30:00"), end: null, allDay: false, kind: "family" }],
  });
  assert.equal(lastNight?.teamShort, "Vikings");
  assert.equal(lastNight?.skol, undefined, "by the household's date");
  // Only the Vikings (ESPN's NFL team 16), and only football.
  assert.deepEqual(game([timed("Gophers football vs Badgers", "2026-12-23T19:00:00", null)]),
    { teamShort: "Gophers", sport: "football", startsAt: at("2026-12-23T19:00:00") }, "another football team");
  assert.equal(game([timed("Wolves vs Lakers", "2026-12-23T19:00:00", null)])?.skol, undefined);
  const otherVikings = gameToday({
    teams: [{ league: "college-football", id: "2502", name: "Portland State Vikings" }], family: [timed("Vikings vs Eagles", "2026-12-23T19:00:00", null)],
    schedules: [], now: NOW, timeZone: ZONE,
  });
  assert.equal(otherVikings?.teamShort, "Vikings");
  assert.equal(otherVikings?.skol, undefined, "another league's Vikings");
  assert.equal(gameToday({ teams: [{ league: "nfl", name: "Minnesota Vikings" }], family: [vikings], schedules: [], now: NOW, timeZone: ZONE })?.skol, undefined,
    "a team without ESPN's id isn't known to be them");
  // Still nothing else from the title.
  assert.deepEqual(Object.keys(game([{ ...vikings, title: "Vikings vs Packers (tickets, section 104)" }]) ?? {}).sort(), ["skol", "sport", "startsAt", "teamShort"]);
}

// Once a game starts, a copy of it isn't a new game (security review of #295): games that started in
// the last two hours still absorb the same team's later events, and only a game still ahead is sent.
{
  const wolves7 = timed("Wolves vs Lakers", "2026-12-23T19:00:00", "2026-12-23T21:30:00");
  const party = timed("Wolves watch party", "2026-12-23T19:30:00", "2026-12-23T22:00:00");
  assert.equal(game([wolves7, party])?.startsAt, at("2026-12-23T19:00:00"), "before the start: the game");
  for (const time of ["19:00", "19:01", "19:25", "19:31", "21:05"]) {
    assert.equal(game([wolves7, party], [], new Date(at(`2026-12-23T${time}:00`))), null, `the 7:30 watch party is the same game (${time})`);
  }
  // The TV's time on the family calendar, the official one on a game schedule; or both on the family calendar.
  const tv = timed("Wolves game", "2026-12-23T19:10:00", null);
  const scheduled7 = timed("Minnesota Timberwolves vs Los Angeles Lakers", "2026-12-23T19:00:00", "2026-12-23T21:30:00");
  assert.equal(game([tv], [scheduled7])?.startsAt, at("2026-12-23T19:00:00"));
  for (const time of ["19:00", "19:01", "19:05", "19:09"]) {
    assert.equal(game([tv], [scheduled7], new Date(at(`2026-12-23T${time}:00`))), null, `the 7:10 TV time is the same game (${time})`);
    assert.equal(game([wolves7, tv], [], new Date(at(`2026-12-23T${time}:00`))), null, `both on the family calendar (${time})`);
  }
  // Another team's game is still its own; the same team two hours on is a new game (a doubleheader).
  assert.equal(game([wolves7, party, timed("Wild vs Kings", "2026-12-23T20:00:00", null)], [], new Date(at("2026-12-23T19:05:00")))?.teamShort, "Wild");
  const twinsLate = timed("Twins vs Yankees", "2026-12-23T16:40:00", null);
  assert.equal(game([timed("Twins vs Yankees", "2026-12-23T13:10:00", null), twinsLate], [], new Date(at("2026-12-23T13:15:00")))?.startsAt,
    at("2026-12-23T16:40:00"), "game two of a doubleheader");
}

// A whole day of server answers through the wall screen's rules (web lib/kioskGameChant.ts, the hook's order:
// the five minutes, said already, chanted lately): the watch party and TV time chant once, and a run of
// "Wolves vs Lakers" every 10 minutes (anyone's invitations on a family calendar, or a published feed)
// chants at most once per team every two hours and three times a day.
{
  const dayStart = Date.parse(at("2026-12-23T00:00:00"));
  const chantsOver = (family: FamilyEventLike[], schedules: FamilyEventLike[], hours = 24) => {
    let memory = readChantMemory(null);
    const chants: Array<{ team: string; at: number }> = [];
    for (let now = dayStart; now < dayStart + hours * 3_600_000; now += 60_000) {
      const sent = gameToday({ teams: MINNESOTA, family, schedules, now: new Date(now), timeZone: ZONE });
      const parsed = chantGame(sent);
      if (!parsed || chantWindow(parsed, now) !== "open" || chantSaid(memory, parsed) || chantedLately(memory, parsed, now)) continue;
      memory = chantMemoryAfter(memory, parsed, now);
      chants.push({ team: parsed.teamShort, at: now });
    }
    return chants;
  };
  const clock = (ms: number) => new Date(ms).toISOString();
  const wolves7 = timed("Wolves vs Lakers", "2026-12-23T19:00:00", "2026-12-23T21:30:00");
  assert.deepEqual(chantsOver([wolves7, timed("Wolves watch party", "2026-12-23T19:30:00", "2026-12-23T22:00:00")], []).map(chant => clock(chant.at)),
    [at("2026-12-23T18:55:00")], "game plus watch party: one chant");
  assert.deepEqual(chantsOver([timed("Wolves game", "2026-12-23T19:10:00", null)], [timed("Minnesota Timberwolves vs Los Angeles Lakers", "2026-12-23T19:00:00", null)])
    .map(chant => clock(chant.at)), [at("2026-12-23T18:55:00")], "game plus the TV's 7:10: one chant");

  const pad = (n: number) => String(n).padStart(2, "0");
  const run = (title: (i: number) => string) => Array.from({ length: 144 }, (_, i) => {
    const minutes = 5 + i * 10;
    return timed(title(i), `2026-12-23T${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}:00`, null);
  });
  const titles = ["Wolves vs Lakers", "Wild vs Kings", "Twins vs Yankees", "Vikings vs Packers"];
  const cases: Array<[string, FamilyEventLike[], FamilyEventLike[]]> = [
    ["family calendar, one team", run(() => "Wolves vs Lakers"), []],
    ["game schedule feed, one team", [], run(() => "Minnesota Timberwolves vs Los Angeles Lakers")],
    ["family calendar, four teams", run(i => titles[i % titles.length]), []],
  ];
  for (const [name, family, schedules] of cases) {
    const chants = chantsOver(family, schedules);
    assert.ok(chants.length >= 1 && chants.length <= 3, `${name}: at most three a day (${chants.length})`);
    for (const [i, chant] of chants.entries()) {
      const before = chants.slice(0, i).filter(other => other.team === chant.team).at(-1);
      assert.ok(!before || chant.at - before.at >= 2 * 3_600_000, `${name}: one per team every two hours`);
    }
  }
}

// The Calendar Labs-shaped fixture (made up; never fetched), read like any calendar feed.
{
  const text = readFileSync(path.resolve(process.cwd(), "test/fixtures/calendarlabs-style-timberwolves.ics"), "utf8");
  const url = "https://www.calendarlabs.example.test/ical-calendar/ics/1/Minnesota_Timberwolves.ics";
  const events = parseCalendarEvents("Wolves schedule", url, text, new Date("2026-12-01T00:00:00Z"), new Date("2027-01-15T00:00:00Z"));
  assert.equal(events.length, 5);
  assert.deepEqual(gameToday({ teams: MINNESOTA, family: [], schedules: events, now: NOW, timeZone: ZONE }),
    { teamShort: "Wolves", sport: "basketball", startsAt: "2026-12-24T01:00:00.000Z" }, "tonight at 7, home vs the Lakers");
  assert.deepEqual(gameToday({ teams: MINNESOTA, family: [], schedules: events, now: new Date(at("2026-12-25T12:00:00")), timeZone: ZONE }),
    { teamShort: "Wolves", sport: "basketball", startsAt: "2026-12-26T02:00:00.000Z", showAt: "2026-12-26T00:45:00.000Z", showUntil: "2026-12-26T01:30:00.000Z" }, "away at Denver, 8 PM Christmas night: its show opens at 6:45");
  assert.equal(gameToday({ teams: MINNESOTA, family: [], schedules: events, now: new Date(at("2026-12-27T12:00:00")), timeZone: ZONE })?.startsAt,
    "2026-12-28T02:30:00.000Z", "opponent named first");
  assert.equal(gameToday({ teams: MINNESOTA, family: [], schedules: events, now: new Date(at("2026-12-30T09:00:00")), timeZone: ZONE }), null,
    "a game with no time yet (all-day) gets no chant");
  assert.equal(gameToday({ teams: [{ league: "nhl", name: "Minnesota Wild" }], family: [], schedules: events, now: NOW, timeZone: ZONE }), null,
    "a schedule for a team the household doesn't follow");
}

// ---------------------------------------------------------------------------
// The "Game schedule" label: never shown, never sorted, never sent to the AI.
{
  assert.ok(CALENDAR_KINDS.includes("games"));
  assert.equal(calendarKind("games"), "games");
  assert.equal(calendarKind(undefined), "mixed", "missing is still mixed");
  assert.ok(isGameSchedule({ kind: "games" }) && !isGameSchedule({ kind: "family" }) && !isGameSchedule({}));
}

const FAMILY_URL = "https://calendar.example.com/family.ics";
const MIXED_URL = "https://calendar.example.com/mixed.ics";
const GAMES_URL = "https://calendar.example.com/wolves-schedule.ics";
const SOURCES = [
  { url: FAMILY_URL, kind: "family" },
  { url: MIXED_URL, kind: "mixed" },
  { url: GAMES_URL, kind: "games" },
];
const ev = (url: string, calendar: string, title: string) =>
  ({ sortKey: eventSortKey(url, title), title, start: "2026-12-23T19:00:00.000Z", allDay: false, calendar, id: `${calendar}:${title}` });

function memoryStore(): SortStore {
  const rows = new Map<string, StoredSort>();
  return {
    async load() { return new Map(rows); },
    async save(_householdId, key, sort) { rows.set(key, sort); },
    async saveExample() { /* not needed */ },
    async remove(_householdId, key) { rows.delete(key); },
  };
}
function fakeClient() {
  const calls: Array<Record<string, unknown>> = [];
  const client: SortingClient = {
    chat: {
      completions: {
        async create(body) {
          calls.push(body);
          const messages = body.messages as Array<{ role: string; content: string }>;
          const { events } = JSON.parse(messages[1].content) as { events: Array<{ n: number }> };
          return { choices: [{ message: { content: JSON.stringify({ events: events.map(event => ({ n: event.n, kind: "family" })) }) } }] };
        },
      },
    },
  };
  return { client, calls };
}

{
  const { client, calls } = fakeClient();
  const sorter = createCalendarSorter({ client: () => client, store: memoryStore(), warn: () => undefined });
  const events = [
    ev(FAMILY_URL, "Family", "Dentist"),
    ev(MIXED_URL, "Mine", "Book club"),
    ev(GAMES_URL, "Wolves schedule", "Minnesota Timberwolves vs Los Angeles Lakers"),
    ev(GAMES_URL, "Wolves schedule", "Minnesota Timberwolves at Denver Nuggets"),
  ];
  assert.deepEqual(withoutGameSchedules(SOURCES, events).map(event => event.title), ["Dentist", "Book club"]);

  // eventsForScreen (the summary's calendar, Homie's calendar, the app's): no game schedule events.
  for (const familyOnly of [true, false]) {
    const shown = await eventsForScreen(sorter, 1, SOURCES, events, familyOnly, 1_000);
    assert.deepEqual(shown.map(event => event.title).sort(), ["Book club", "Dentist"], `family only: ${familyOnly}`);
  }
  const sorted = await sorter.sort(1, SOURCES, events, 1_000);
  assert.ok(sorted.every(result => !result.event.title.startsWith("Minnesota Timberwolves")), "sort() never returns a game schedule's events");
  // The AI family/work sort only ever saw the Mixed calendar's event.
  assert.ok(calls.length >= 1);
  const sent = JSON.stringify(calls);
  assert.ok(sent.includes("Book club"));
  assert.ok(!/Timberwolves|Lakers|Nuggets|Wolves schedule/.test(sent), "a game schedule's events never go to the AI");

  // Only a game schedule: nothing to show and no AI call at all.
  const before = calls.length;
  assert.deepEqual(await eventsForScreen(sorter, 2, SOURCES, events.slice(2), false, 1_000), []);
  assert.equal(calls.length, before);
}

// getKioskCalendar (every calendar the family sees: wall screen, app, Homie, get-ready ideas, Settings'
// lists and the who-is-it-for pass) never even fetches a game schedule; getGameScheduleCalendar reads
// only those. Plain http links are refused before any network, so a fetch would show as an error.
{
  const sources = [
    { label: "Family", url: "http://calendar.example.test/family.ics", kind: "family" as const },
    { label: "Wolves schedule", url: "http://calendar.example.test/wolves.ics", kind: "games" as const },
  ];
  const wall = await getKioskCalendar(sources, 14, 2_000);
  assert.deepEqual(wall.errors, ["Family"], "the game schedule was never read for the calendar");
  assert.deepEqual(wall.pending, []);
  const games = await getGameScheduleCalendar(sources, 2_000);
  assert.deepEqual(games.errors, ["Wolves schedule"], "only the game schedule is read for the chant");
  assert.deepEqual(games.pending, []);
}

// Where game schedules may be read: only the summary route (for the chant). Voice and the AI never.
{
  const srcDir = path.resolve(process.cwd(), "src");
  const files = ["lib", "routes"].flatMap(dir => readdirSync(path.join(srcDir, dir)).filter(file => file.endsWith(".ts")).map(file => `${dir}/${file}`));
  const read = (file: string) => readFileSync(path.join(srcDir, file), "utf8");
  for (const file of files) {
    const source = read(file);
    if (/\bgetGameScheduleCalendar\b/.test(source)) assert.ok(["lib/kioskFeeds.ts", "routes/kiosk.ts"].includes(file), `${file} reads game schedules`);
    // (savedShows only checks a team is one of the household's: it reads no schedule.)
    if (/from "\.\.?\/(?:lib\/)?gameChant"/.test(source)) assert.ok(["routes/kiosk.ts", "routes/gameShows.ts", "lib/gameShows.ts", "lib/gameShowRules.ts", "lib/savedShows.ts"].includes(file), `${file} uses the chant's matcher`);
    if (/voice/i.test(file)) assert.ok(!/gameSchedules\(|getGameScheduleCalendar|gameChant/.test(source), `${file} never sees game schedules`);
  }
  // The family's calendars leave game schedules out where they're counted or listed.
  assert.match(read("routes/kiosk.ts"), /const calendarSources = calendarsToShow\(feeds\.calendars\)/);
  assert.match(read("routes/kioskVoice.ts"), /calendarsToShow\(\(await getKioskFeedConfig\(scope\.householdId\)\)\.calendars\)/);
  assert.match(read("routes/appScreens.ts"), /const sources = calendarsToShow\(feeds\.calendars\)/);
  assert.match(read("lib/calendarSuggestionsService.ts"), /calendarsToShow\(\(await getKioskFeedConfig\(householdId\)\)\.calendars\)/);
}

console.log("game chant tests passed");
