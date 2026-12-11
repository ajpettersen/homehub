import assert from "node:assert/strict";
import {
  MAX_RESPONSE_BYTES,
  currentSeason,
  espnApiBase,
  forgetEspnCache,
  gameState,
  getLeagueSnapshot,
  normalizeEspnLogin,
  parseLeagueLink,
  problemMessage,
  settingsProblemMessage,
  findAccountLeagues,
  parseFanLeagues,
  espnFanBase,
  snapshotTtl,
  teamView,
  cleanName,
} from "../src/lib/espnFantasy";
import { ESPN_LOGIN_PURPOSE, decryptSecret, encryptSecret } from "../src/lib/hatchCrypto";
import { fantasySpokenReply, fantasyVoiceLines, ordinal, type KioskFantasyTeam } from "../src/lib/espnFantasy";
import { parseVoiceCommand, voiceNeedsAi } from "../src/lib/voiceCommands";
import { describeHousehold } from "../src/lib/voiceAi";
// @ts-expect-error plain JS test helper
import { FAKE_LOGIN, startFakeEspn } from "./fakeEspn.mjs";

// ── league links ──────────────────────────────────────────────────────────────
assert.deepEqual(parseLeagueLink("https://fantasy.espn.com/football/league?leagueId=123456&seasonId=2026"),
  { sport: "ffl", leagueId: "123456", season: 2026, teamId: null });
assert.deepEqual(parseLeagueLink("fantasy.espn.com/football/team?leagueId=42&teamId=3&seasonId=2025"),
  { sport: "ffl", leagueId: "42", season: 2025, teamId: 3 });
assert.deepEqual(parseLeagueLink("https://fantasy.espn.com/basketball/league/standings?leagueId=9"),
  { sport: "fba", leagueId: "9", season: null, teamId: null });
assert.ok("error" in parseLeagueLink("https://evil.example/football/league?leagueId=1"), "only ESPN hosts");
assert.ok("error" in parseLeagueLink("https://espn.com.evil.example/football/league?leagueId=1"), "suffix tricks don't pass");
assert.ok("error" in parseLeagueLink("https://fantasy.espn.com/football/league"), "a league id is required");
assert.ok("error" in parseLeagueLink("https://fantasy.espn.com/football/league?leagueId=1%2F..%2F2"), "ids are digits only");
assert.ok("error" in parseLeagueLink("https://fantasy.espn.com/hockey/league?leagueId=1"));
assert.ok("error" in parseLeagueLink(42));

// ── seasons ───────────────────────────────────────────────────────────────────
assert.equal(currentSeason("ffl", new Date("2026-12-11T12:00:00Z")), 2026);
assert.equal(currentSeason("ffl", new Date("2027-01-05T12:00:00Z")), 2026, "January playoffs belong to last fall's season");
assert.equal(currentSeason("ffl", new Date("2027-08-20T12:00:00Z")), 2027);
assert.equal(currentSeason("fba", new Date("2026-12-11T12:00:00Z")), 2027);
assert.equal(currentSeason("flb", new Date("2026-06-11T12:00:00Z")), 2026);

// ── the private-league login ──────────────────────────────────────────────────
assert.deepEqual(normalizeEspnLogin(FAKE_LOGIN.espnS2, "11111111-2222-3333-4444-555555555555"), FAKE_LOGIN, "braces are added");
assert.deepEqual(normalizeEspnLogin(`espn_s2=${FAKE_LOGIN.espnS2}`, `SWID=${FAKE_LOGIN.swid.toLowerCase()}`), FAKE_LOGIN);
assert.ok("error" in normalizeEspnLogin(`${FAKE_LOGIN.espnS2}; other=1`, FAKE_LOGIN.swid), "no cookie injection");
assert.ok("error" in normalizeEspnLogin(`${FAKE_LOGIN.espnS2}\r\nX: y`, FAKE_LOGIN.swid), "no header injection");
assert.ok("error" in normalizeEspnLogin(FAKE_LOGIN.espnS2, "{not-a-guid}"));
assert.ok("error" in normalizeEspnLogin("short", FAKE_LOGIN.swid));
// Its own encryption purpose: a Spotify or Hatch key can't open it, nor it them.
const sealed = encryptSecret(JSON.stringify(FAKE_LOGIN), "session-secret", ESPN_LOGIN_PURPOSE);
assert.ok(!sealed.includes(FAKE_LOGIN.swid) && !sealed.includes("espn"));
assert.equal(decryptSecret(sealed, "session-secret", ESPN_LOGIN_PURPOSE), JSON.stringify(FAKE_LOGIN));
assert.equal(decryptSecret(sealed, "session-secret"), null);
assert.equal(decryptSecret(sealed, "other-secret", ESPN_LOGIN_PURPOSE), null);

// ── names and states ──────────────────────────────────────────────────────────
assert.equal(cleanName("  Team‮evil\u0007  name "), "Teamevil name");
assert.equal(cleanName("x".repeat(60)).length, 40);
assert.equal(gameState(null, "ffl", 0), "unknown");
assert.equal(gameState(1000, "ffl", 0), "to_play");
assert.equal(gameState(0, "ffl", 60_000), "playing");
assert.equal(gameState(0, "ffl", 5 * 60 * 60_000), "done");
assert.equal(problemMessage("login_rejected"), "Ask a parent to reconnect ESPN.", "the wall screen just asks for a grown-up");
assert.ok(settingsProblemMessage("login_rejected").includes("espn_s2"));
for (const problem of ["private", "login_rejected", "not_found", "unsupported", "unavailable"] as const) {
  assert.ok(!problemMessage(problem).includes(FAKE_LOGIN.swid));
}

// ── production ignores the fake server ───────────────────────────────────────
assert.equal(espnApiBase({ NODE_ENV: "production", ESPN_FANTASY_API_URL: "http://127.0.0.1:1" }), "https://lm-api-reads.fantasy.espn.com");
assert.equal(espnApiBase({ ESPN_FANTASY_API_URL: "http://127.0.0.1:1/" }), "http://127.0.0.1:1");
assert.equal(espnApiBase({}), "https://lm-api-reads.fantasy.espn.com");

// ── against the fake ESPN server ─────────────────────────────────────────────
let clock = Date.UTC(2026, 11, 13, 20, 0, 0);
let mode = "ok";
const fake = await startFakeEspn({ now: () => clock, mode: () => mode });
const env = { ESPN_FANTASY_API_URL: fake.url };
try {
  forgetEspnCache();
  const result = await getLeagueSnapshot({ sport: "ffl", leagueId: "111111", env, now: clock });
  assert.equal(result.problem, null);
  const snapshot = result.snapshot!;
  assert.equal(snapshot.leagueName, "Pettersen Family League");
  assert.equal(snapshot.season, 2026);
  assert.equal(snapshot.matchupPeriod, 14);
  assert.equal(snapshot.teams.length, 10);
  assert.equal(snapshot.teams[0].name, "Liam's Lightning");
  assert.equal(snapshot.teams[0].standing, 1);
  assert.equal(snapshot.matchups.length, 4, "only this week's games");
  assert.equal(snapshot.live, true, "two pro games are being played");
  assert.equal(snapshotTtl(snapshot, clock), 60_000, "live games refresh every minute");

  // Only GETs went out, to the read paths, with the week filter, and no cookie for a public league.
  const leagueRequests = fake.requests.filter((r: { path: string }) => r.path.includes("/leagues/"));
  assert.equal(leagueRequests.length, 2);
  for (const request of leagueRequests) assert.equal(request.headers.cookie, undefined);
  const matchupRequest = leagueRequests.find((r: { views: string[] }) => r.views.includes("mBoxscore"));
  assert.equal(matchupRequest.query.scoringPeriodId, "14");
  assert.deepEqual(JSON.parse(matchupRequest.headers["x-fantasy-filter"]), { schedule: { filterMatchupPeriodIds: { value: [14] } } });

  const liam = teamView(snapshot, 1)!;
  assert.equal(liam.team.wins, 10);
  assert.equal(liam.teamCount, 10);
  assert.equal(liam.matchup!.opponent!.name, "Emma's End Zone");
  assert.equal(liam.matchup!.week, 14);
  assert.equal(liam.matchup!.playoff, true);
  assert.equal(liam.matchup!.result, null);
  const starters = liam.matchup!.starters;
  assert.equal(starters.length, 9, "bench and IR aren't starters");
  assert.deepEqual(starters.map(p => p.slot), ["QB", "RB", "RB", "WR", "WR", "TE", "FLEX", "D/ST", "K"]);
  assert.equal(starters.find(p => p.name === "Patrick Mahomes")!.game, "done");
  assert.equal(starters.find(p => p.name === "Bijan Robinson")!.game, "playing");
  assert.equal(starters.find(p => p.name === "Ja'Marr Chase")!.game, "to_play");
  assert.equal(starters.find(p => p.name === "Ravens D/ST")!.game, "bye");
  assert.equal(starters.find(p => p.name === "Travis Kelce")!.injury, "Q");
  assert.equal(starters.find(p => p.name === "Patrick Mahomes")!.points, 3, "this week's points, not last week's");
  assert.equal(liam.matchup!.leftToPlay, 5);
  assert.equal(liam.matchup!.playingNow, 2);
  assert.equal(teamView(snapshot, 9)!.matchup, null, "no game this week");
  assert.equal(teamView(snapshot, 4)!.matchup!.opponent!.name, "Liam's Lightning", "the away side sees the home team");
  assert.equal(teamView(snapshot, 77), null);

  // Cached: a second look within the minute doesn't call ESPN.
  const before = fake.requests.length;
  await getLeagueSnapshot({ sport: "ffl", leagueId: "111111", env, now: clock + 30_000 });
  assert.equal(fake.requests.length, before);
  // Concurrent looks share one fetch.
  clock += 61_000;
  await Promise.all([1, 2, 3].map(() => getLeagueSnapshot({ sport: "ffl", leagueId: "111111", env, now: clock })));
  assert.equal(fake.requests.filter((r: { path: string }) => r.path.includes("/leagues/")).length, 4);

  // An outage keeps the last good data, marked stale, and backs off.
  mode = "down";
  clock += 61_000;
  const down = await getLeagueSnapshot({ sport: "ffl", leagueId: "111111", env, now: clock });
  assert.equal(down.problem, "unavailable");
  assert.equal(down.stale, true);
  assert.equal(down.snapshot!.leagueName, "Pettersen Family League");
  const during = fake.requests.length;
  const again = await getLeagueSnapshot({ sport: "ffl", leagueId: "111111", env, now: clock + 10_000 });
  assert.equal(fake.requests.length, during, "no retry inside the backoff");
  assert.equal(again.stale, true);
  mode = "ok";
  const back = await getLeagueSnapshot({ sport: "ffl", leagueId: "111111", env, now: clock + 31_000 });
  assert.equal(back.problem, null);
  assert.equal(back.stale, false);

  // Too big, not JSON, a redirect, or the edge's HTML 403: an outage, never followed, never "refused".
  for (const bad of ["huge", "garbage", "redirect", "html403"]) {
    forgetEspnCache();
    mode = bad;
    const before = fake.requests.length;
    const outcome = await getLeagueSnapshot({ sport: "ffl", leagueId: "111111", env, now: clock });
    assert.equal(outcome.problem, "unavailable", bad);
    assert.equal(outcome.snapshot, null);
    assert.equal(fake.requests.length, before + 1, `${bad}: one request, no redirect followed`);
  }
  assert.ok(MAX_RESPONSE_BYTES < 4 * 1024 * 1024);
  mode = "ok";

  // Nothing at all from ESPN, no old data: a problem and no snapshot, no throw.
  forgetEspnCache();
  const missing = await getLeagueSnapshot({ sport: "ffl", leagueId: "999", env, now: clock });
  assert.deepEqual(missing, { snapshot: null, problem: "not_found", stale: false });

  // Private leagues: no login → "private"; the right login works; a wrong one is "login_rejected".
  forgetEspnCache();
  assert.equal((await getLeagueSnapshot({ sport: "ffl", leagueId: "222222", env, now: clock })).problem, "private");
  const privateOk = await getLeagueSnapshot({ sport: "ffl", leagueId: "222222", env, now: clock, login: FAKE_LOGIN });
  assert.equal(privateOk.problem, null);
  assert.equal(privateOk.snapshot!.leagueName, "Secret Squirrel League");
  const sent = fake.requests.filter((r: { path: string }) => r.path.endsWith("/222222")).at(-1);
  assert.equal(sent.headers.cookie, `espn_s2=${FAKE_LOGIN.espnS2}; SWID=${FAKE_LOGIN.swid}`);
  const wrong = await getLeagueSnapshot({
    sport: "ffl", leagueId: "222222", env, now: clock,
    login: { espnS2: FAKE_LOGIN.espnS2.replace("fake", "nope"), swid: FAKE_LOGIN.swid },
  });
  assert.equal(wrong.problem, "login_rejected");
  assert.equal(wrong.snapshot, null, "a different login never gets another login's cached data");
  // The pro schedule request never carries the login.
  for (const request of fake.requests.filter((r: { path: string }) => /seasons\/\d{4}$/.test(r.path))) {
    assert.equal(request.headers.cookie, undefined);
  }

  // An expired login: ESPN answers 401 (or, some days, a league with no teams).
  for (const expired of ["expired", "empty"]) {
    forgetEspnCache();
    mode = expired;
    const refused = await getLeagueSnapshot({ sport: "ffl", leagueId: "222222", env, now: clock, login: FAKE_LOGIN });
    assert.equal(refused.problem, "login_rejected", expired);
  }
  mode = "ok";

  // Finding the account's leagues through ESPN's fan profile.
  const found = await findAccountLeagues(FAKE_LOGIN, { env, now: clock });
  assert.deepEqual(found.map(league => [league.sport, league.leagueId, league.season, league.teamId]), [
    ["fba", "444444", 2027, 4], ["ffl", "111111", 2026, 1], ["ffl", "222222", 2026, 9],
  ], "this season only, every sport, newest first");
  assert.equal(found.find(league => league.leagueId === "222222")!.leagueName, "Secret Squirrel League");
  const fanRequest = fake.requests.filter((r: { path: string }) => r.path.startsWith("/apis/v2/fans/")).at(-1);
  assert.equal(fanRequest.headers.cookie, `espn_s2=${FAKE_LOGIN.espnS2}; SWID=${FAKE_LOGIN.swid}`);
  await assert.rejects(findAccountLeagues({ ...FAKE_LOGIN, swid: "{11111111-2222-3333-4444-555555555556}" }, { env, now: clock }),
    (err: { problem?: string }) => err.problem === "login_rejected");
  mode = "fan_down";
  await assert.rejects(findAccountLeagues(FAKE_LOGIN, { env, now: clock }), (err: { problem?: string }) => err.problem === "unavailable");
  mode = "ok";

  // Sports that aren't supported yet don't call ESPN.
  const count = fake.requests.length;
  assert.equal((await getLeagueSnapshot({ sport: "fba", leagueId: "111111", env, now: clock })).problem, "unsupported");
  assert.equal(fake.requests.length, count);

  // ESPN can't be reached at all.
  forgetEspnCache();
  const unreachable = await getLeagueSnapshot({ sport: "ffl", leagueId: "111111", env: { ESPN_FANTASY_API_URL: "http://127.0.0.1:9" }, now: clock });
  assert.equal(unreachable.problem, "unavailable");
} finally {
  await fake.close();
}

// The fan profile: unknown shapes give nothing, never a throw.
assert.deepEqual(parseFanLeagues(null), []);
assert.deepEqual(parseFanLeagues({ preferences: [{ metaData: { entry: { gameId: 1, seasonId: 2026, groups: [{ groupId: "1/../2" }] } } }] }), []);
assert.equal(espnFanBase({ NODE_ENV: "production", ESPN_FANTASY_API_URL: "http://127.0.0.1:1" }), "https://fan.api.espn.com");

// Between games: refresh at the next kickoff, at most every 10 minutes, at least every minute.
const idle = { live: false, nextKickoff: null } as Parameters<typeof snapshotTtl>[0];
assert.equal(snapshotTtl(idle, 0), 600_000);
assert.equal(snapshotTtl({ ...idle, nextKickoff: 120_000 }, 0), 125_000);
assert.equal(snapshotTtl({ ...idle, nextKickoff: 1_000 }, 0), 60_000);

// ── voice ─────────────────────────────────────────────────────────────────────
const fantasyRead = (said: string) => parseVoiceCommand(said, { localTime: "18:00" });
assert.deepEqual(fantasyRead("How's Liam's team doing?"), { type: "read", topic: "fantasy", mealType: null, person: "liam" });
assert.deepEqual(fantasyRead("who's winning Emma's game"), { type: "read", topic: "fantasy", mealType: null, person: "emma" });
assert.deepEqual(fantasyRead("how many points does my team have"), { type: "read", topic: "fantasy", mealType: null, person: null });
assert.deepEqual(fantasyRead("what's the score in my fantasy league"), { type: "read", topic: "fantasy", mealType: null, person: null });
assert.equal(voiceNeedsAi(fantasyRead("How's Liam's team doing?"), "How's Liam's team doing?"), false, "fantasy scores are a free, fixed answer");
assert.notEqual((fantasyRead("what's our game plan for today") as { topic?: string }).topic, "fantasy");
assert.notEqual((fantasyRead("what's the weather") as { topic?: string }).topic, "fantasy");
assert.notEqual((fantasyRead("when is Emma's game") as { topic?: string }).topic, "fantasy", "a real game is the calendar's");
assert.notEqual((fantasyRead("what time is my game") as { topic?: string }).topic, "fantasy");
assert.notEqual(fantasyRead("bench Mahomes on my team").type, "read", "no lineup changes, ever");

const forgedSnapshot = (await (async () => {
  clock = Date.UTC(2026, 11, 13, 20, 0, 0);
  const again = await startFakeEspn({ now: () => clock });
  try {
    forgetEspnCache();
    return (await getLeagueSnapshot({ sport: "ffl", leagueId: "111111", env: { ESPN_FANTASY_API_URL: again.url }, now: clock })).snapshot!;
  } finally {
    await again.close();
  }
})());
const entry = (memberName: string, teamId: number): KioskFantasyTeam => ({
  key: `1:${teamId}`, memberId: teamId, memberName, color: "#000", initials: memberName[0], sport: "ffl",
  leagueName: forgedSnapshot.leagueName, problem: null, stale: false, seasonOver: false, updatedAt: clock,
  view: teamView(forgedSnapshot, teamId),
});
const kids = [entry("Liam Pettersen", 1), entry("Emma Pettersen", 4), entry("Nora", 9)];
const liamSays = fantasySpokenReply(kids, "liam");
assert.match(liamSays, /^Liam's team is behind, \d+ to \d+, with 5 players still to play\. They're 10 and 3, in 1st place of 10\.$/);
assert.ok(!liamSays.includes("Lightning") && !liamSays.includes("End Zone"), "team names (chosen by strangers) aren't read aloud");
assert.match(fantasySpokenReply(kids, "emma"), /^Emma's team is winning/);
assert.match(fantasySpokenReply(kids, "nora"), /^Nora's team has no game this week\. They're 2 and 10 and 1, in 9th place of 10\.$/);
assert.match(fantasySpokenReply([kids[1], { ...kids[2], memberId: kids[1].memberId, memberName: "Emma Pettersen" }], "emma"), /^Emma's team is winning.*\. Emma's other team has no game this week\. They're 2 and 10 and 1/);
assert.match(fantasySpokenReply(kids, "zed"), /^I don't know zed's team\. Liam's team/);
assert.match(fantasySpokenReply([kids[0]], null), /^Liam's team is behind/);
assert.match(fantasySpokenReply([], null), /No fantasy teams are set up yet/);
assert.match(fantasySpokenReply(null, null), /can't get the fantasy scores/);
assert.match(fantasySpokenReply([{ ...kids[0], view: null, problem: "x" }], null), /can't get Liam's team/);
assert.equal(ordinal(1), "1st"); assert.equal(ordinal(12), "12th"); assert.equal(ordinal(22), "22nd"); assert.equal(ordinal(13), "13th");

// The AI gets the summary as household data (a user message), not as rules.
const lines = fantasyVoiceLines(kids);
assert.match(lines[0], /^Liam Pettersen's ESPN fantasy football team "Liam's Lightning" in "Pettersen Family League": record 10-3, 1st of 10\. Week 14 \(playoffs\) vs "Emma's End Zone"/);
const household = describeHousehold({
  dateLabel: "Sunday, December 13, 2026", localTime: "14:00", family: [], events: null, meals: [], chores: [], reminders: [],
  weather: null, music: { status: "not_connected", nowPlaying: null, speakers: [], playlists: [] }, timers: [], generalQuestions: true, fantasy: lines,
});
assert.ok(household.includes("Fantasy teams (ESPN, read-only"));
assert.ok(household.includes("Liam's Lightning"));

console.log("espn-fantasy tests passed");
