// A pretend ESPN fantasy API for tests and local wall screen work. It answers
// the same paths and views as lm-api-reads.fantasy.espn.com, in the same
// shapes, for two leagues:
//   111111 — public, 10 teams, week 14, games in every state
//   222222 — private: needs espn_s2=FAKE… and SWID={…} below
//   555555 — private, and the FAKE_LOGIN account isn't in it (401 for everyone)
// and ESPN's fan profile (/apis/v2/fans/{SWID}), which lists the leagues the
// FAKE_LOGIN account is in, the way "find my leagues" reads it.
// Run it on its own with `node scripts/fake-espn.mjs` and set
// ESPN_FANTASY_API_URL=http://127.0.0.1:5070 for the API server.

import { createServer } from "node:http";

/**
 * Disney's sign-in (registerdisney.go.com) as "Sign in with ESPN" calls it.
 * FAKE_SIGN_IN signs in and gets FAKE_LOGIN back. Other emails act out what a
 * real account might run into: captcha@… (a bot check), code@… (a one-time
 * code), locked@… (429), weird@… (signed in, but no espn_s2 in the answer).
 * Anything else is a wrong password, like Disney's AUTHORIZATION_CREDENTIALS.
 */
export const FAKE_SIGN_IN = { email: "parent@example.com", password: "correct horse battery staple" };

export const FAKE_LOGIN = {
  espnS2: "AEBfakeEspnS2CookieValue%2Bthat%2Fis%2Flong%2Benough%3Dfor%2Bthe%2Bcheck0123456789",
  swid: "{11111111-2222-3333-4444-555555555555}",
};

const TEAM_NAMES = [
  ["Liam's Lightning", "LL"], ["Touchdown Tacos", "TACO"], ["The Gridiron Geese", "GOOSE"], ["Emma's End Zone", "EMMA"],
  ["Blitz Brigade", "BLTZ"], ["Fumble Bees", "BEES"], ["Pigskin Pirates", "ARRR"], ["Couch Coaches", "COCH"],
  ["Hail Mary Hens", "HENS"], ["Sunday Snackers", "SNAK"],
];

const PLAYERS = [
  // [name, defaultPositionId, proTeamId, slotId]
  ["Patrick Mahomes", 1, 12, 0], ["Bijan Robinson", 2, 1, 2], ["Saquon Barkley", 2, 21, 2], ["Ja'Marr Chase", 3, 4, 4],
  ["Justin Jefferson", 3, 16, 4], ["Travis Kelce", 4, 12, 6], ["Puka Nacua", 3, 14, 23], ["Ravens D/ST", 16, 33, 16],
  ["Harrison Butker", 5, 12, 17], ["Bench Guy", 2, 9, 20], ["Hurt Guy", 3, 9, 21],
];
// Baseball: same pro teams and game times, its own lineup slots.
const PLAYERS_BY_SPORT = {
  ffl: PLAYERS,
  flb: [
    ["Cal Raleigh", 2, 12, 0], ["Freddie Freeman", 3, 1, 1], ["Jose Altuve", 4, 21, 2], ["Bobby Witt Jr.", 6, 4, 4],
    ["Aaron Judge", 9, 16, 5], ["Juan Soto", 9, 14, 5], ["Tarik Skubal", 1, 12, 14], ["Emmanuel Clase", 11, 1, 15],
    ["Bench Guy", 9, 9, 16], ["Hurt Guy", 1, 9, 17],
  ],
};
const BENCH = { ffl: [20, 21], flb: [16, 17] };
/**
 * Baseball leagues: 888888 head-to-head points, 999999 head-to-head
 * categories, 101010 rotisserie. Their 2026 season is over (it's the
 * off-season); 2027 answers only in mode "baseball_live" (mid-May).
 */
export const FAKE_BASEBALL = { points: "888888", categories: "999999", roto: "101010" };

/**
 * @param {{ now?: () => number, week?: number, sport?: "ffl" | "flb", season?: number, leagueId?: string }} [options]
 * Football is in its playoffs (week 14 after a 13-week season): 1v4, 2v3 and
 * 5v6 in the bracket, 7v8 in the consolation ladder, 9 and 10 knocked out.
 * Baseball 2027 is mid-season: day 45 of matchup 7, everyone playing; 2026
 * is over (its last matchup, 24, decided).
 * Kickoffs are placed around `now()`: pro team 12 already finished, 1 and 21
 * are playing, 4/16/14 kick off in two hours, 33 is on a bye, the rest finished.
 */
export function fakeEspnData(options = {}) {
  const now = options.now ?? (() => Date.now());
  const sport = options.sport ?? "ffl";
  const daily = sport !== "ffl";
  const finished = daily && options.season === 2026;
  const week = options.week ?? (daily ? (finished ? 186 : 45) : 14);
  const matchupPeriod = daily ? (finished ? 24 : 7) : week;
  const scoringType = options.leagueId === FAKE_BASEBALL.categories ? "H2H_CATEGORY" : options.leagueId === FAKE_BASEBALL.roto ? "ROTO" : "H2H_POINTS";
  const players = PLAYERS_BY_SPORT[sport];
  const bench = BENCH[sport];
  const kickoffFor = (proTeamId) => {
    const t = now();
    if (proTeamId === 33) return null; // bye
    if ([1, 21].includes(proTeamId)) return t - 60 * 60_000;
    if ([4, 16, 14].includes(proTeamId)) return t + 2 * 60 * 60_000;
    return t - 26 * 60 * 60_000;
  };
  const proIds = [1, 4, 9, 12, 14, 16, 21, 33];
  const proSchedule = {
    settings: {
      proTeams: proIds.map(id => {
        const kickoff = kickoffFor(id);
        return {
          id,
          abbrev: `T${id}`,
          proGamesByScoringPeriod: kickoff === null ? {} : { [week]: [{ id: 400 + id, date: kickoff, homeProTeamId: id, awayProTeamId: 99 }] },
        };
      }),
    },
  };

  const members = TEAM_NAMES.map((_, i) => ({ id: `{MEMBER-${i + 1}}`, displayName: `owner${i + 1}`, firstName: `Owner`, lastName: `${i + 1}` }));
  const teams = TEAM_NAMES.map(([name, abbrev], i) => ({
    id: i + 1,
    abbrev,
    name,
    owners: [`{MEMBER-${i + 1}}`],
    playoffSeed: i + 1,
    record: { overall: { wins: 10 - i, losses: 3 + i - (i > 6 ? 1 : 0), ties: i > 6 ? 1 : 0, pointsFor: 1500 - i * 40.5, pointsAgainst: 1400 } },
  }));

  const roster = (teamId) => ({
    entries: players.map(([fullName, defaultPositionId, proTeamId, lineupSlotId], index) => {
      const kickoff = kickoffFor(proTeamId);
      const played = kickoff !== null && kickoff < now();
      const points = played ? Math.round((teamId * 3 + index * 2.7) * 10) / 10 : 0;
      return {
        lineupSlotId,
        playerId: 1000 + index,
        playerPoolEntry: {
          appliedStatTotal: points,
          player: {
            fullName,
            defaultPositionId,
            proTeamId,
            injuryStatus: index === 5 ? "QUESTIONABLE" : index === 10 ? "INJURY_RESERVE" : "ACTIVE",
            stats: [
              { scoringPeriodId: week, statSourceId: 0, statSplitTypeId: 1, appliedTotal: points },
              { scoringPeriodId: week, statSourceId: 1, statSplitTypeId: 1, appliedTotal: 10 + index },
              { scoringPeriodId: week - 1, statSourceId: 0, statSplitTypeId: 1, appliedTotal: 99 },
            ],
          },
        },
      };
    }),
  });
  const side = (teamId) => {
    const r = roster(teamId);
    const total = r.entries.filter(e => !bench.includes(e.lineupSlotId))
      .reduce((sum, e) => sum + e.playerPoolEntry.appliedStatTotal, 0);
    const cumulativeScore = scoringType === "H2H_CATEGORY" ? { wins: 4 + (teamId % 3), losses: 4 - (teamId % 3), ties: 2 } : undefined;
    return { teamId, cumulativeScore, totalPoints: Math.round(total * 100) / 100, totalPointsLive: Math.round(total * 100) / 100, totalProjectedPointsLive: Math.round((total + 40) * 100) / 100, rosterForCurrentScoringPeriod: r };
  };
  // Football week 14: 1v4, 2v3, 5v6 in the bracket, 7v8 consolation; 9 and 10 are out.
  // Basketball and hockey: everyone plays, regular season.
  const pairs = daily ? [[1, 4], [2, 3], [5, 6], [7, 8], [9, 10]] : [[1, 4], [2, 3], [5, 6], [7, 8]];
  const tierFor = (i) => (daily ? "NONE" : i === 3 ? "LOSERS_CONSOLATION_LADDER" : "WINNERS_BRACKET");
  const schedule = [
    // Last matchup, finished: must be ignored.
    { id: 1, matchupPeriodId: matchupPeriod - 1, home: { teamId: 1, totalPoints: 100 }, away: { teamId: 2, totalPoints: 90 }, winner: "HOME", playoffTierType: "NONE" },
    ...pairs.map(([home, away], i) => ({
      id: 10 + i, matchupPeriodId: matchupPeriod, home: side(home), away: side(away), winner: finished ? "HOME" : "UNDECIDED", playoffTierType: tierFor(i),
    })),
  ];

  const league = (id) => ({
    id: Number(id),
    seasonId: daily ? (options.season ?? 2027) : 2026,
    scoringPeriodId: week,
    status: { currentMatchupPeriod: matchupPeriod, isActive: !finished, latestScoringPeriod: week, finalScoringPeriod: daily ? 186 : 17 },
    settings: {
      name: id === "222222" ? "Secret Squirrel League" : daily ? `Pettersen Baseball (${scoringType})` : "Pettersen Family League",
      scheduleSettings: { matchupPeriodCount: daily ? 21 : 13, playoffTeamCount: 6 },
      scoringSettings: { scoringType },
    },
    members,
    teams,
  });
  return { proSchedule, league, schedule };
}

function fakeDisney(req, res, url, mode) {
  const json = (status, body, headers = {}) => res.writeHead(status, { "content-type": "application/json", ...headers }).end(JSON.stringify(body));
  const fail = (status, code) => json(status, { data: null, error: { keyCategory: "FAILURE_BY_DESIGN", errors: [{ code, category: "FAILURE_BY_DESIGN" }] } });
  if (req.method !== "POST" || !url.pathname.startsWith("/jgc/v8/client/ESPN-ONESITE.WEB-PROD/")) { fail(404, "CLIENT_NOT_FOUND"); return; }
  if (mode === "down") { res.writeHead(503).end("{}"); return; }
  if (mode === "redirect") { res.writeHead(302, { location: "http://127.0.0.1:1/steal" }).end(); return; }
  if (mode === "html403" && url.pathname.endsWith("/guest/login")) { res.writeHead(403, { "content-type": "text/html" }).end("<html>Access Denied</html>"); return; }
  if (url.pathname.endsWith("/api-key")) { json(200, { data: null, error: null }, { "api-key": "fake-api-key-123" }); return; }
  if (!url.pathname.endsWith("/guest/login")) { fail(404, "NOT_FOUND"); return; }
  let raw = "";
  req.on("data", chunk => { raw += chunk; });
  req.on("end", () => {
    if (req.headers.authorization !== "APIKEY fake-api-key-123") { fail(401, "AUTHORIZATION_INVALID_OR_EXPIRED_TOKEN"); return; }
    let body = {};
    try { body = JSON.parse(raw); } catch { /* bad body */ }
    const email = String(body.loginValue ?? "").toLowerCase();
    if (email.startsWith("captcha@")) { fail(400, "PALOMINO_CHECK_FAILED"); return; }
    if (email.startsWith("code@")) { fail(400, "OTP_REQUIRED"); return; }
    if (email.startsWith("locked@")) { fail(429, "RATE_LIMITED"); return; }
    if (email.startsWith("weird@")) { json(200, { data: { token: { access_token: "x" }, profile: {} }, error: null }); return; }
    if (email !== FAKE_SIGN_IN.email || body.password !== FAKE_SIGN_IN.password) { fail(400, "AUTHORIZATION_CREDENTIALS"); return; }
    json(200, {
      data: {
        token: { access_token: "fake-access", swid: FAKE_LOGIN.swid },
        profile: { swid: FAKE_LOGIN.swid, email: FAKE_SIGN_IN.email },
        s2: FAKE_LOGIN.espnS2,
      },
      error: null,
    });
  });
}

/**
 * Starts the fake server. `requests` records every request (path, query, and
 * headers) so tests can check what was sent.
 * @param {{ port?: number, now?: () => number, week?: number, mode?: () => string }} [options]
 *   mode(): "ok" (default), "down" (503), "slow" (never answers), "huge" (an 11 MB body), "garbage" (not JSON), "redirect",
 *   "expired" (every login refused with 401), "empty" (a logged-in league comes back with no teams), "fan_down" (only the fan API is 503),
 *   "league_400" (ESPN turns the league request down), "matchups_400" (only the matchups request)
 */
export function startFakeEspn(options = {}) {
  const requests = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://fake");
    requests.push({ path: url.pathname, views: url.searchParams.getAll("view"), query: Object.fromEntries(url.searchParams), headers: req.headers });
    const mode = options.mode?.() ?? "ok";
    if (url.pathname.startsWith("/jgc/v8/client/")) { fakeDisney(req, res, url, mode); return; }
    if (req.method !== "GET") { res.writeHead(405).end(); return; }
    if (mode === "down") { res.writeHead(503).end("{}"); return; }
    if (mode === "slow") return; // never answers
    if (mode === "garbage") { res.writeHead(200, { "content-type": "text/html" }).end("<html>maintenance</html>"); return; }
    if (mode === "html403") { res.writeHead(403, { "content-type": "text/html" }).end("<html>Access Denied</html>"); return; }
    if (mode === "redirect") { res.writeHead(302, { location: "http://127.0.0.1:1/steal" }).end(); return; }
    if (mode === "huge") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(`{"pad":"${"x".repeat(11 * 1024 * 1024)}"}`);
      return;
    }
    // Real ESPN answers its old /apps/fantasy/ path (which HomeHub used by mistake until December 2026) with an HTML 403.
    if (url.pathname.startsWith("/apps/fantasy/")) {
      res.writeHead(403, { "content-type": "text/html" }).end("<html><head><title>403 Forbidden</title></head></html>");
      return;
    }
    const sportMatch = /^\/apis\/v3\/games\/(ffl|flb)\/seasons\/(\d{4})(?:\/segments\/0\/leagues\/(\d+))?$/.exec(url.pathname);
    const data = fakeEspnData({ ...options, sport: sportMatch?.[1] ?? "ffl", season: Number(sportMatch?.[2] ?? 2026), leagueId: sportMatch?.[3] });
    const cookie = req.headers.cookie ?? "";
    const loggedIn = cookie.includes(`espn_s2=${FAKE_LOGIN.espnS2}`) && cookie.includes(`SWID=${FAKE_LOGIN.swid}`);
    if (mode === "expired" && cookie) {
      res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ messages: ["Not authorized"] }));
      return;
    }
    const send = (body) => { res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body)); };

    if (url.pathname.startsWith("/apis/v2/fans/")) {
      if (mode === "fan_down") { res.writeHead(503).end("{}"); return; }
      if (!loggedIn || decodeURIComponent(url.pathname.slice("/apis/v2/fans/".length)) !== FAKE_LOGIN.swid) {
        res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ error: "unauthorized" }));
        return;
      }
      const entry = (gameId, seasonId, groupId, groupName, entryId, teamName, abbrev = "FFL") => ({
        id: `pref-${groupId}-${seasonId}`, type: { id: 9, code: "fantasy" },
        metaData: { entry: { gameId, seasonId, entryId, abbrev, entryMetadata: { teamName }, groups: [{ groupId, groupName, groupSize: 10 }] } },
      });
      send({
        id: FAKE_LOGIN.swid,
        preferences: [
          entry(1, 2026, 222222, "Secret Squirrel League", 9, "Hail Mary Hens"),
          entry(1, 2026, 111111, "Pettersen Family League", 1, "Liam's Lightning"),
          // The same account holds a second team in that league (a co-managed kid's team).
          { ...entry(1, 2026, 111111, "Pettersen Family League", 4, "Emma's End Zone"), id: "pref-111111-2026-b" },
          entry(1, 2025, 333333, "Last Year's League", 2, "Old Team"),
          entry(3, 2027, 444444, "Hoops League", 4, "Dunkers", "FBA"),
          entry(2, 2026, 888888, "Pettersen Baseball League", 2, "Dingers", "FLB"),
          { id: "not-fantasy", type: { id: 1, code: "team" }, metaData: { team: { id: 16 } } },
        ],
      });
      return;
    }
    let match = /^\/apis\/v3\/games\/(?:ffl|flb)\/seasons\/(\d{4})$/.exec(url.pathname);
    if (match) { send(data.proSchedule); return; }
    match = /^\/apis\/v3\/games\/(?:ffl|flb)\/seasons\/(\d{4})\/segments\/0\/leagues\/(\d+)$/.exec(url.pathname);
    if (match?.[2] === "555555") {
      res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ messages: ["You are not authorized to view this League."] }));
      return;
    }
    // Baseball's 2027 season only exists mid-season (mode "baseball_live"); 2026 is over.
    const baseballSeasonExists = match?.[1] === "2026" || (match?.[1] === "2027" && mode === "baseball_live");
    const known = sportMatch?.[1] === "ffl" ? ["111111", "222222"]
      : sportMatch?.[1] === "flb" && baseballSeasonExists ? Object.values(FAKE_BASEBALL) : [];
    if (!match || !known.includes(match[2])) {
      res.writeHead(404, { "content-type": "application/json" }).end(JSON.stringify({ messages: ["Not found"] }));
      return;
    }
    if (match[2] === "222222") {
      if (!loggedIn) {
        res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ messages: ["You are not authorized to view this League."] }));
        return;
      }
    }
    const views = url.searchParams.getAll("view");
    // A real league ESPN turns down: the league itself, or only its matchups.
    if (mode === "league_400" || (mode === "matchups_400" && views.includes("mMatchupScore"))) {
      res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ messages: ["Bad request"] }));
      return;
    }
    if (views.includes("mMatchupScore")) {
      let filterIds = null;
      try { filterIds = JSON.parse(String(req.headers["x-fantasy-filter"] ?? "null"))?.schedule?.filterMatchupPeriodIds?.value ?? null; } catch { /* ignore */ }
      send({ id: Number(match[2]), scoringPeriodId: data.league(match[2]).scoringPeriodId, schedule: data.schedule.filter(m => !filterIds || filterIds.includes(m.matchupPeriodId)) });
      return;
    }
    send(mode === "empty" && cookie ? { ...data.league(match[2]), teams: [] } : data.league(match[2]));
  });
  return new Promise((resolve) => {
    server.listen(options.port ?? 0, "127.0.0.1", () => {
      const address = server.address();
      resolve({
        url: `http://127.0.0.1:${typeof address === "object" && address ? address.port : options.port}`,
        requests,
        close: () => new Promise(done => { server.closeAllConnections?.(); server.close(() => done()); }),
      });
    });
  });
}
