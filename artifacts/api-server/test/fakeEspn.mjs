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

/**
 * @param {{ now?: () => number, week?: number }} [options]
 * Kickoffs are placed around `now()`: pro team 12 already finished, 1 and 21
 * are playing, 4/16/14 kick off in two hours, 33 is on a bye, the rest finished.
 */
export function fakeEspnData(options = {}) {
  const now = options.now ?? (() => Date.now());
  const week = options.week ?? 14;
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
    entries: PLAYERS.map(([fullName, defaultPositionId, proTeamId, lineupSlotId], index) => {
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
    const total = r.entries.filter(e => e.lineupSlotId !== 20 && e.lineupSlotId !== 21)
      .reduce((sum, e) => sum + e.playerPoolEntry.appliedStatTotal, 0);
    return { teamId, totalPoints: Math.round(total * 100) / 100, totalPointsLive: Math.round(total * 100) / 100, totalProjectedPointsLive: Math.round((total + 40) * 100) / 100, rosterForCurrentScoringPeriod: r };
  };
  // Week 14: teams pair up 1v4, 2v3, 5v6, 7v8; 9 and 10 have no game (out of the playoffs).
  const pairs = [[1, 4], [2, 3], [5, 6], [7, 8]];
  const schedule = [
    // Last week, finished: must be ignored.
    { id: 1, matchupPeriodId: week - 1, home: { teamId: 1, totalPoints: 100 }, away: { teamId: 2, totalPoints: 90 }, winner: "HOME", playoffTierType: "NONE" },
    ...pairs.map(([home, away], i) => ({
      id: 10 + i, matchupPeriodId: week, home: side(home), away: side(away), winner: "UNDECIDED", playoffTierType: "WINNERS_BRACKET",
    })),
  ];

  const league = (id) => ({
    id: Number(id),
    seasonId: 2026,
    scoringPeriodId: week,
    status: { currentMatchupPeriod: week, isActive: true, latestScoringPeriod: week, finalScoringPeriod: 17 },
    settings: { name: id === "222222" ? "Secret Squirrel League" : "Pettersen Family League", scheduleSettings: { matchupPeriodCount: 14, playoffTeamCount: 8 } },
    members,
    teams,
  });
  return { proSchedule, league, schedule };
}

/**
 * Starts the fake server. `requests` records every request (path, query, and
 * headers) so tests can check what was sent.
 * @param {{ port?: number, now?: () => number, week?: number, mode?: () => string }} [options]
 *   mode(): "ok" (default), "down" (503), "slow" (never answers), "huge" (a 4 MB body), "garbage" (not JSON), "redirect",
 *   "expired" (every login refused with 401), "empty" (a logged-in league comes back with no teams), "fan_down" (only the fan API is 503)
 */
export function startFakeEspn(options = {}) {
  const requests = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://fake");
    requests.push({ path: url.pathname, views: url.searchParams.getAll("view"), query: Object.fromEntries(url.searchParams), headers: req.headers });
    const mode = options.mode?.() ?? "ok";
    if (req.method !== "GET") { res.writeHead(405).end(); return; }
    if (mode === "down") { res.writeHead(503).end("{}"); return; }
    if (mode === "slow") return; // never answers
    if (mode === "garbage") { res.writeHead(200, { "content-type": "text/html" }).end("<html>maintenance</html>"); return; }
    if (mode === "html403") { res.writeHead(403, { "content-type": "text/html" }).end("<html>Access Denied</html>"); return; }
    if (mode === "redirect") { res.writeHead(302, { location: "http://127.0.0.1:1/steal" }).end(); return; }
    if (mode === "huge") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(`{"pad":"${"x".repeat(4 * 1024 * 1024)}"}`);
      return;
    }
    const data = fakeEspnData(options);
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
      const entry = (gameId, seasonId, groupId, groupName, entryId, teamName) => ({
        id: `pref-${groupId}-${seasonId}`, type: { id: 9, code: "fantasy" },
        metaData: { entry: { gameId, seasonId, entryId, abbrev: "FFL", entryMetadata: { teamName }, groups: [{ groupId, groupName, groupSize: 10 }] } },
      });
      send({
        id: FAKE_LOGIN.swid,
        preferences: [
          entry(1, 2026, 222222, "Secret Squirrel League", 9, "Hail Mary Hens"),
          entry(1, 2026, 111111, "Pettersen Family League", 1, "Liam's Lightning"),
          entry(1, 2025, 333333, "Last Year's League", 2, "Old Team"),
          entry(3, 2027, 444444, "Hoops League", 4, "Dunkers"),
          { id: "not-fantasy", type: { id: 1, code: "team" }, metaData: { team: { id: 16 } } },
        ],
      });
      return;
    }
    let match = /^\/apps\/fantasy\/ffl\/seasons\/(\d{4})$/.exec(url.pathname);
    if (match) { send(data.proSchedule); return; }
    match = /^\/apps\/fantasy\/ffl\/seasons\/(\d{4})\/segments\/0\/leagues\/(\d+)$/.exec(url.pathname);
    if (match?.[2] === "555555") {
      res.writeHead(401, { "content-type": "application/json" }).end(JSON.stringify({ messages: ["You are not authorized to view this League."] }));
      return;
    }
    if (!match || !["111111", "222222"].includes(match[2])) {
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
