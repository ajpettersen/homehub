// Local-only fake Ring, for trying Settings → Ring and the Home card without
// a real account. Start it, then run the API server with
//   RING_OAUTH_URL=http://127.0.0.1:5075 RING_API_URL=http://127.0.0.1:5075
// (both are ignored in production). Sign in with FAKE_RING_LOGIN and
// FAKE_RING_CODE from test/fakeRing.mjs.
// FAKE_RING_MODE_FILE=/path/to/file: the file's text picks a failure mode
// ("down", "rate", "too_many", "revoked", "history_down"…) on each request.
import { readFileSync } from "node:fs";
import { startFakeRing } from "../test/fakeRing.mjs";

const port = Number(process.env.PORT ?? 5075);
const modeFile = process.env.FAKE_RING_MODE_FILE;
const mode = () => {
  if (!modeFile) return "ok";
  try { return readFileSync(modeFile, "utf8").trim() || "ok"; } catch { return "ok"; }
};
const server = await startFakeRing({ port, mode });
console.log(`Fake Ring listening on ${server.url}`);
