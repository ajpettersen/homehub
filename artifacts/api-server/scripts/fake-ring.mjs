// Local-only fake Ring, for trying Settings → Ring and the Home card without
// a real account. Start it, then run the API server with
//   RING_OAUTH_URL=http://127.0.0.1:5075 RING_API_URL=http://127.0.0.1:5075
// (both are ignored in production). Sign in with FAKE_RING_LOGIN and
// FAKE_RING_CODE from test/fakeRing.mjs.
// For live view add RING_APP_API_URL and RING_SNAPS_URL (the same http
// address) and RING_SIGNAL_URL=ws://127.0.0.1:5075, and open
// http://127.0.0.1:5075/camera in a browser tab: that page plays every
// camera with a moving test picture, so real video reaches the screen.
// More modes: "camera_asleep", "camera_refuses", "no_still", and
// "battery_low" / "battery_dead" (the Front Door doorbell at 15%, then also
// offline) for the Ring battery alerts.
// FAKE_RING_MODE_FILE=/path/to/file: the file's text picks a failure mode
// ("down", "rate", "too_many", "revoked", "history_down"…) on each request.
//
// Ring's push (rings and motion the moment they happen): this also starts a
// pretend Google push service on ports 5080 (registration) and 5081 (the push
// connection). Add RING_PUSH=on RING_PUSH_GOOGLE_URL=http://127.0.0.1:5080
// RING_PUSH_MCS_URL=tcp://127.0.0.1:5081 to the API server, connect Ring, then
//   curl -X POST 'http://127.0.0.1:5075/fake/push?device=1001&kind=ding'
//   curl -X POST 'http://127.0.0.1:5075/fake/push?device=2001&kind=motion'
// (1001 is the Front Door doorbell, 2001 the Driveway camera, 2002 the
// Backyard Floodlight).
import { readFileSync } from "node:fs";
import { startFakeRing } from "../test/fakeRing.mjs";
import { ringPushPayload, startFakeRingPush } from "../test/fakeRingPush.mjs";

const port = Number(process.env.PORT ?? 5075);
const modeFile = process.env.FAKE_RING_MODE_FILE;
const mode = () => {
  if (!modeFile) return "ok";
  try { return readFileSync(modeFile, "utf8").trim() || "ok"; } catch { return "ok"; }
};
const push = await startFakeRingPush({ httpPort: Number(process.env.PUSH_PORT ?? 5080), mcsPort: Number(process.env.PUSH_MCS_PORT ?? 5081), mode });
const server = await startFakeRing({
  port,
  mode,
  push: (token, deviceId, kind, name) => push.send(token, ringPushPayload({ deviceId, kind, name })),
});
console.log(`Fake Ring listening on ${server.url}`);
console.log(`Fake push: RING_PUSH=on RING_PUSH_GOOGLE_URL=${push.googleUrl} RING_PUSH_MCS_URL=${push.mcsUrl}`);
