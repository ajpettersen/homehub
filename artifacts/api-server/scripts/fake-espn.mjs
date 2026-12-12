// Local-only fake ESPN fantasy API, for trying the wall screen's Teams tab
// without a real league. Start it, then run the API server with
// ESPN_FANTASY_API_URL=http://127.0.0.1:5070 and ESPN_SIGN_IN_URL=http://127.0.0.1:5070.
// In Settings → Fantasy teams, sign in with FAKE_SIGN_IN from test/fakeEspn.mjs
// (or try captcha@…, code@…, locked@…) and press "Find my leagues"
// (football 111111 is public, 222222 private; basketball 666666, hockey 777777).
// FAKE_ESPN_MODE_FILE=/path/to/file: the file's text picks a failure mode
// ("expired", "down", "empty", "fan_down"…, see startFakeEspn) on each request.
import { readFileSync } from "node:fs";
import { startFakeEspn } from "../test/fakeEspn.mjs";

const port = Number(process.env.PORT ?? 5070);
const modeFile = process.env.FAKE_ESPN_MODE_FILE;
const mode = () => {
  if (!modeFile) return "ok";
  try { return readFileSync(modeFile, "utf8").trim() || "ok"; } catch { return "ok"; }
};
const server = await startFakeEspn({ port, mode });
console.log(`Fake ESPN listening on ${server.url}`);
