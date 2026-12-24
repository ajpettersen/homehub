// Local-only fake Roborock, for trying Settings → Home & devices → Roborock,
// Home's vacuum card and Homie's vacuum commands without a real account or
// vacuum. Start it, then run the API server with
//   ROBOROCK_IOT_URL=http://127.0.0.1:5078
// (ignored in production; the fake hands back its own home-data server and
// its MQTT broker at tcp://127.0.0.1:5079 when you sign in). Sign in with
// FAKE_EMAIL and FAKE_CODE from test/fakeRoborock.mjs.
// FAKE_ROBOROCK_MODE_FILE=/path/to/file: the file's text picks a mode
// ("robot_check", "too_many_codes", "too_many_codes_today",
// "login_too_many_codes", "revoked", "mqtt_unauthorized", "silent",
// "refuses"), read every second.
import { readFileSync } from "node:fs";
import { FAKE_CODE, FAKE_EMAIL, startFakeRoborock } from "../test/fakeRoborock.mjs";

const port = Number(process.env.PORT ?? 5078);
const mqttPort = Number(process.env.MQTT_PORT ?? 5079);
const modeFile = process.env.FAKE_ROBOROCK_MODE_FILE;
const fake = await startFakeRoborock({ port, mqttPort });
if (modeFile) {
  setInterval(() => {
    try { fake.state.mode = readFileSync(modeFile, "utf8").trim() || "ok"; } catch { fake.state.mode = "ok"; }
  }, 1000);
}
console.log(`Fake Roborock: sign-in and home data on ${fake.url}, broker on ${fake.mqttUrl}`);
console.log(`Sign in as ${FAKE_EMAIL} with the code ${FAKE_CODE}.`);
