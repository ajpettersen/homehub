// Local-only fake ESPN fantasy API, for trying the wall screen's Teams tab
// without a real league. Start it, then run the API server with
// ESPN_FANTASY_API_URL=http://127.0.0.1:5070 and add the league
// https://fantasy.espn.com/football/league?leagueId=111111 in Settings
// (222222 is a private league; its login is FAKE_LOGIN in test/fakeEspn.mjs).
import { startFakeEspn } from "../test/fakeEspn.mjs";

const port = Number(process.env.PORT ?? 5070);
const server = await startFakeEspn({ port });
console.log(`Fake ESPN listening on ${server.url}`);
