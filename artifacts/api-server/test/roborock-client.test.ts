import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import path from "node:path";
import express from "express";
import {
  CODE_HOLD_FIRST_MS,
  CODE_HOLD_MAX_MS,
  RoborockError,
  forgetRoborockSession,
  holdRoborockCodes,
  parseStoredLogin,
  refreshRoborockHome,
  requestRoborockCode,
  resetRoborockLimits,
  roborockBaseUrls,
  roborockCodeHold,
  roborockRpc,
  roborockUrlAllowed,
  setRoborockRpcTimeout,
  signInWithRoborockCode,
  type RoborockLogin,
} from "../src/lib/roborockClient";
import roborockRouter, { setRoborockRouteReadsForTests } from "../src/routes/roborock";
import { VACUUM_COMMANDS, decodeV1Message, encodeV1Message, hawkHeader, mqttParams, rpcAnswer, rpcRequest } from "../src/lib/roborockProtocol";
import { MiniMqtt, MqttError } from "../src/lib/roborockMqtt";
import { createServer, type Socket as NetSocket } from "node:net";
import { describeVacuum, parseLastCleaned, parseRoomMapping, parseVacuumStatus } from "../src/lib/vacuumState";
import { forgetVacuums, readVacuums, readVacuumsWithin, resetVacuums, runVacuumCommand, takeWallVacuumCommand, vacuumVoiceInfo, type VacuumDeps } from "../src/lib/vacuums";
import type { RoborockLoginStore, StoredRoborockLogin } from "../src/lib/roborockConnection";
import { RING_TOKEN_PURPOSE, ROBOROCK_LOGIN_PURPOSE, decryptSecret, encryptSecret } from "../src/lib/hatchCrypto";
import { connectionProblems, CONNECTION_CHECKS } from "../src/lib/connectionHealth";
// @ts-expect-error a plain .mjs helper shared with scripts/fake-roborock.mjs
import { FAKE_CODE, FAKE_DEVICE, FAKE_EMAIL, FAKE_TOKEN, fakeDecode, fakeEncode, startFakeRoborock } from "./fakeRoborock.mjs";

const isProblem = (problem: string) => (error: unknown) => error instanceof RoborockError && error.problem === problem;
const src = path.resolve("src");
const read = (file: string) => readFileSync(path.join(src, file), "utf8");
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"])\/\/.*$/gm, "$1");

// ── the code is the limit: these commands and nothing else ────────────────────
assert.deepEqual([...VACUUM_COMMANDS].sort(), [
  "app_charge", "app_pause", "app_segment_clean", "app_start", "get_clean_summary", "get_room_mapping", "get_status", "resume_segment_clean", "resume_zoned_clean",
], "only status, rooms and the clean summary are read; only start, carry on, pause, dock and clean rooms are sent");
const files = ["lib/roborockProtocol.ts", "lib/roborockClient.ts", "lib/roborockMqtt.ts", "lib/roborockConnection.ts", "lib/vacuums.ts", "lib/vacuumState.ts", "lib/voiceVacuum.ts", "routes/roborock.ts"];
for (const file of files) {
  const body = code(read(file));
  // Any Roborock command-shaped word in code: only the allowed ones.
  for (const [, word] of body.matchAll(/["'`]((?:app|get|set|upd|del|save|load|start|stop|resume|test|enable|disable|reset|change|switch|sync|retry)_[a-z0-9_]+)["'`]/g)) {
    assert.ok((VACUUM_COMMANDS as readonly string[]).includes(word), `${file} names a command that isn't allowed: ${word}`);
  }
  // Never the map, the camera, driving it, settings, schedules, do-not-disturb or firmware.
  for (const pattern of [/map_v1|get_map|map_upload|retry_request|\bget_multi_maps\b/, /camera|video|photo|snapshot/i, /app_rc_|remote.?control/i, /set_dnd|dnd_timer|timer_|_timer\b/, /ota|firmware|upgrade/i, /\bconsumable|reset_consumable/, /\bvolume|sound_|set_custom_mode|set_water/]) {
    assert.doesNotMatch(body, pattern, `${file} mentions ${pattern}`);
  }
}
// The client's HTTP calls, in full: sign-in, the home's id and the home's data. No map or device-setting endpoints.
const client = code(read("lib/roborockClient.ts"));
const paths = [...client.matchAll(/roborockFetch\([^,]+, "([^"]+)"/g)].map(match => match[1]).sort();
assert.deepEqual(paths, ["/api/v1/getHomeDetail", "/api/v1/getUrlByEmail", "/api/v3/app/agreement/latest", "/api/v3/key/sign", "/api/v4/auth/email/login/code", "/api/v4/email/code/send"]);
assert.match(client, /for \(const path of \[`\/v3\/user\/homes\/\$\{homeId\}`, `\/user\/homes\/\$\{homeId\}`\]\)/, "the home's data is the only Hawk-signed read");
assert.equal([...client.matchAll(/roborockFetch\(/g)].length, 8, "no other HTTP call");
// The MQTT client only subscribes to a vacuum's answers and publishes to its own request topic.
assert.match(read("lib/roborockProtocol.ts"), /publish: `rr\/m\/i\/\$\{rriot\.u\}\/\$\{username\}\/\$\{duid\}`/);
assert.doesNotMatch(code(read("lib/roborockMqtt.ts")), /fetch\(|http/, "the broker client only talks MQTT");
// Nothing reachable from the wall screen calls the client except through lib/vacuums.ts, and nothing in /api/kiosk talks to Roborock directly.
for (const file of ["routes/kioskVoice.ts", "lib/voiceAi.ts", "lib/voiceCommands.ts", "lib/voiceHouseholdData.ts", "lib/voiceVacuum.ts"]) {
  assert.doesNotMatch(read(file), /from "\.\.?\/(?:lib\/)?roborock(?:Client|Protocol|Mqtt|Connection)"/, `${file} goes through lib/vacuums.ts`);
}
// Logs: outcome codes, counts and milliseconds only. Never the error object, the email, the code, a token, a key, a vacuum or a room.
const LOG_KEYS = new Set(["reason", "outcome", "roborockCode", "holdMinutes", "ms", "vacuums", "supported", "rooms", "action", "event", "problem"]);
for (const file of ["routes/roborock.ts", "lib/vacuums.ts", "lib/voiceVacuum.ts"]) {
  const body = code(read(file));
  for (const call of body.matchAll(/(?:req\.log|logger)\.\w+\(\{([^}]*)\}/g)) {
    for (const [, key] of call[1].matchAll(/(?:^|,)\s*(\w+)\s*(?=[:,]|$)/g)) assert.ok(LOG_KEYS.has(key), `${file} logs ${key}`);
    assert.doesNotMatch(call[1], /:\s*err\s*(?:,|$)|email|token|localKey|duid|\.name\b(?!\s*:)|rooms(?!\.length)\b(?=\s*[,}]|$)/, `${file} logs something it shouldn't: ${call[1]}`);
  }
  assert.doesNotMatch(body, /(?:req\.log|logger)\.\w+\(\s*err/, `${file} never logs an error object`);
}
assert.doesNotMatch(code(read("lib/roborockClient.ts")), /logger|console\./, "the client never logs");

// ── the protocol: frames and Hawk ─────────────────────────────────────────────
const rriot = { u: "user", s: "sess", h: "hawk", k: "mqttk", r: { a: "https://api-us.roborock.com", m: "ssl://mqtt-us.roborock.com:8883" } };
{
  const { id, message } = rpcRequest("get_status", [], rriot, 1_766_000_000_000);
  assert.ok(id >= 10000 && id < 32768);
  const frame = encodeV1Message(message, "localkey12345678");
  const theirs = fakeDecode(frame, "localkey12345678");
  assert.equal(theirs.protocol, 101);
  const inner = JSON.parse(JSON.parse(theirs.payload.toString("utf8")).dps["101"]);
  assert.equal(inner.method, "get_status");
  assert.equal(inner.id, id);
  assert.deepEqual(inner.params, []);
  assert.equal(typeof inner.security.endpoint, "string");
  // Their answer, our decoder.
  const answerFrame = fakeEncode(102, Buffer.from(JSON.stringify({ dps: { 102: JSON.stringify({ id, result: [{ state: 8, battery: 77 }] }) } })), "localkey12345678");
  const decoded = decodeV1Message(answerFrame, "localkey12345678");
  assert.ok(decoded);
  assert.deepEqual(rpcAnswer(decoded!), { id, result: [{ state: 8, battery: 77 }] });
  assert.equal(decodeV1Message(answerFrame, "wrongkey12345678"), null, "the wrong key reads nothing");
  const broken = Buffer.from(answerFrame);
  broken[25] ^= 0xff;
  assert.equal(decodeV1Message(broken, "localkey12345678"), null, "a bad checksum reads nothing");
  assert.throws(() => rpcRequest("app_rc_move" as never, [], rriot), "a command that isn't allowed can't even be built");
  assert.throws(() => rpcRequest("get_map_v1" as never, [], rriot));
  const header = hawkHeader(rriot, "/v3/user/homes/1", { now: 1_766_000_000_000, nonce: "abcdefgh" });
  assert.match(header, /^Hawk id="user",s="sess",ts="1766000000",nonce="abcdefgh",mac="[A-Za-z0-9+/=]+"$/);
  const topics = mqttParams(rriot, "duid1");
  assert.equal(topics.username.length, 8);
  assert.equal(topics.publish, `rr/m/i/user/${topics.username}/duid1`);
  assert.equal(topics.subscribe, `rr/m/o/user/${topics.username}/duid1`);
}

// ── status in words ───────────────────────────────────────────────────────────
assert.deepEqual(parseVacuumStatus([{ state: 8, battery: 100, error_code: 0, in_cleaning: 0 }]), { state: 8, battery: 100, errorCode: 0, inCleaning: 0 });
assert.equal(describeVacuum(parseVacuumStatus([{ state: 100, battery: 100 }])).text, "Docked");
assert.equal(describeVacuum(parseVacuumStatus([{ state: 18, battery: 60, in_cleaning: 3 }]), { rooms: ["Kitchen", "Hallway"] }).text, "Cleaning the Kitchen and Hallway");
assert.equal(describeVacuum(parseVacuumStatus([{ state: 12, battery: 40, error_code: 4 }])).phase, "stuck");
assert.equal(describeVacuum(parseVacuumStatus([{ state: 6, battery: 40 }])).text, "Going back to the dock");
assert.equal(describeVacuum(null, { online: false }).phase, "offline");
assert.equal(describeVacuum(parseVacuumStatus([{ state: 28, battery: 60 }])).text, "Busy", "the camera's call mode is just busy, never named");
assert.deepEqual(parseRoomMapping([[16, "11", 14], [17, "12"]]), [{ segment: 16, roomId: "11" }, { segment: 17, roomId: "12" }]);
assert.deepEqual(parseRoomMapping("junk"), []);
const now = Date.UTC(2026, 11, 18, 12);
assert.equal(parseLastCleaned({ records: [now / 1000 - 3600, now / 1000 - 7200] }, now), now - 3_600_000);
assert.equal(parseLastCleaned([1, 2, 3, [now / 1000 - 60]], now), now - 60_000);
assert.equal(parseLastCleaned({ records: ["x"] }, now), null);

// ── addresses ─────────────────────────────────────────────────────────────────
assert.equal(roborockUrlAllowed("api", "https://usiot.roborock.com", true), true);
assert.equal(roborockUrlAllowed("api", "https://api-us.roborock.com", true), true);
assert.equal(roborockUrlAllowed("mqtt", "ssl://mqtt-us-2.roborock.com:8883", true), true);
assert.equal(roborockUrlAllowed("api", "http://usiot.roborock.com", true), false, "never plain http in production");
assert.equal(roborockUrlAllowed("api", "https://roborock.com.evil.example", true), false);
assert.equal(roborockUrlAllowed("api", "https://127.0.0.1:5078", true), false);
assert.equal(roborockUrlAllowed("mqtt", "tcp://mqtt-us.roborock.com:1883", true), false, "the broker over TLS only");
assert.equal(roborockUrlAllowed("api", "https://user:pw@usiot.roborock.com", true), false);
assert.equal(roborockUrlAllowed("api", "http://127.0.0.1:5078", false), true, "the fake works outside production");
{
  const before = { env: process.env.NODE_ENV, url: process.env.ROBOROCK_IOT_URL };
  process.env.ROBOROCK_IOT_URL = "http://127.0.0.1:1";
  process.env.NODE_ENV = "production";
  assert.ok(roborockBaseUrls().every(url => url.startsWith("https://") && url.endsWith(".roborock.com")), "ROBOROCK_IOT_URL is ignored in production");
  process.env.NODE_ENV = "development";
  assert.deepEqual(roborockBaseUrls(), ["http://127.0.0.1:1"]);
  if (before.env === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = before.env;
  if (before.url === undefined) delete process.env.ROBOROCK_IOT_URL; else process.env.ROBOROCK_IOT_URL = before.url;
}

// ── a broker that stops answering pings is noticed ───────────────────────────
{
  // A broker that takes the login, then answers pings (or doesn't).
  const broker = (answersPings: boolean) => new Promise<{ port: number; close: () => void }>(resolve => {
    const sockets: NetSocket[] = [];
    const server = createServer(socket => {
      sockets.push(socket);
      let first = true;
      socket.on("data", (chunk: Buffer) => {
        if (first) {
          first = false;
          socket.write(Buffer.from([0x20, 0x03, 0x00, 0x00, 0x00]));
          return;
        }
        if (answersPings && chunk[0] === 0xc0) socket.write(Buffer.from([0xd0, 0x00]));
      });
      socket.on("error", () => {});
    });
    server.listen(0, "127.0.0.1", () => resolve({
      port: (server.address() as { port: number }).port,
      close: () => { for (const socket of sockets) socket.destroy(); server.close(); },
    }));
  });
  const quiet = await broker(false);
  const lively = await broker(true);
  try {
    const open = (port: number) => MiniMqtt.connect({ url: `tcp://127.0.0.1:${port}`, username: "u", password: "p", allowPlain: true, keepaliveSeconds: 1 });
    const dead = await open(quiet.port);
    const alive = await open(lively.port);
    const closedWith = new Promise<MqttError>(resolve => dead.whenClosed(resolve));
    let aliveClosed = false;
    alive.whenClosed(() => { aliveClosed = true; });
    const started = Date.now();
    const err = await Promise.race([closedWith, new Promise<null>(resolve => setTimeout(() => resolve(null), 4_000))]);
    assert.ok(err instanceof MqttError && err.problem === "timeout", "no PINGRESP within 1.5x the keepalive fails the client");
    assert.ok(Date.now() - started < 3_200, "about a keepalive plus half again");
    assert.equal(dead.closed, true);
    assert.equal(aliveClosed, false, "a broker that answers stays connected");
    assert.equal(alive.closed, false);
    alive.close();
  } finally {
    quiet.close();
    lively.close();
  }
}

// ── against the fake: sign-in, reading, commands ─────────────────────────────
const fake = await startFakeRoborock();
process.env.ROBOROCK_IOT_URL = fake.url;
setRoborockRpcTimeout(1_500);
const HOUSEHOLD = 9_001;
let clock = Date.now();
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
// Python-roborock's own limit: one sign-in call a second.
const paced = async <T>(run: () => Promise<T>): Promise<T> => {
  await wait(1_050);
  return run();
};

try {
  // A made-up email: Roborock doesn't know it.
  await assert.rejects(paced(() => requestRoborockCode("nobody@example.com")), isProblem("bad_email"));
  await assert.rejects(requestRoborockCode("not an email"), isProblem("bad_email"));

  // A robot check stops at once, and nothing more is sent.
  fake.state.mode = "robot_check";
  const asked = fake.state.requests.length;
  await assert.rejects(paced(() => requestRoborockCode(FAKE_EMAIL)), isProblem("robot_check"));
  assert.equal(fake.state.requests.length, asked + 1, "one request, then it stops");
  assert.equal(roborockCodeHold(), null, "a robot check at getUrlByEmail doesn't hold codes");
  fake.state.mode = "too_many_codes";
  resetRoborockLimits();
  await assert.rejects(paced(() => requestRoborockCode(FAKE_EMAIL)), isProblem("too_many_codes"));
  fake.state.mode = "ok";

  resetRoborockLimits();
  const pending = await paced(() => requestRoborockCode(FAKE_EMAIL));
  assert.equal(fake.state.codesSent, 1);
  assert.equal(pending.baseUrl, fake.url);
  assert.ok(!JSON.stringify(pending).includes(FAKE_EMAIL), "the pending step keeps no email");
  await assert.rejects(signInWithRoborockCode(pending, FAKE_EMAIL, "12ab", HOUSEHOLD), isProblem("wrong_code"));
  await assert.rejects(paced(() => signInWithRoborockCode(pending, FAKE_EMAIL, "999999", HOUSEHOLD)), isProblem("wrong_code"));
  resetRoborockLimits();
  const login = await paced(() => signInWithRoborockCode(pending, FAKE_EMAIL, FAKE_CODE, HOUSEHOLD));
  assert.equal(fake.state.signIns, 1);
  assert.equal(login.token, FAKE_TOKEN);
  assert.deepEqual(login.vacuums.map(vacuum => [vacuum.name, vacuum.pv, vacuum.model]), [["Rosie", "1.0", "roborock.vacuum.a51"], ["Upstairs bot", "B01", "roborock.vacuum.b01x"]]);
  assert.deepEqual(login.rooms.map(room => room.name), ["Kitchen", "Hallway", "Living Room"]);
  const kept = JSON.stringify(login);
  for (const secret of [FAKE_EMAIL, FAKE_CODE, FAKE_DEVICE.sn]) assert.ok(!kept.includes(secret), `the login keeps no ${secret}`);
  assert.deepEqual(parseStoredLogin(kept), login, "the login round-trips");
  const secret = "test-session-secret-0123456789abcdef";
  assert.equal(decryptSecret(encryptSecret(kept, secret, ROBOROCK_LOGIN_PURPOSE), secret, ROBOROCK_LOGIN_PURPOSE), kept);
  assert.equal(decryptSecret(encryptSecret(kept, secret, ROBOROCK_LOGIN_PURPOSE), secret, RING_TOKEN_PURPOSE), null, "its own key purpose");

  // An in-memory store standing in for roborock_connections.
  let stored: StoredRoborockLogin | null = { login, needsReconnect: false, version: new Date(1) };
  const store: RoborockLoginStore = {
    async load() { return stored; },
    async update(_household, next, version) { if (stored && stored.version.getTime() === version.getTime()) stored = { ...stored, login: next, version: new Date(version.getTime() + 1) }; },
    async markNeedsReconnect(_household, version) { if (stored && stored.version.getTime() === version.getTime()) stored = { ...stored, needsReconnect: true }; },
  };
  const activity: Array<Record<string, unknown>> = [];
  const problems: string[] = [];
  const deps: VacuumDeps = {
    store, rpc: roborockRpc, refreshHome: refreshRoborockHome, now: () => clock,
    onProblem: (event, problem) => problems.push(`${event}:${problem}`),
    record: async item => { activity.push(item as unknown as Record<string, unknown>); },
  };

  // Home's card: status, rooms, last cleaned. Reads only.
  const first = await readVacuums(HOUSEHOLD, deps);
  assert.equal(first.status, "ok");
  assert.equal(first.vacuums.length, 2);
  const [rosie, other] = first.vacuums;
  assert.equal(rosie.name, "Rosie");
  assert.equal(rosie.phase, "docked");
  assert.equal(rosie.battery, 100);
  assert.deepEqual(rosie.rooms, ["Kitchen", "Hallway", "Living Room"]);
  assert.ok(rosie.lastCleanedAt, "last cleaned from the summary");
  assert.match(rosie.key, /^[A-Za-z0-9_-]{22}$/);
  assert.ok(!JSON.stringify(first).includes(FAKE_DEVICE.duid) && !JSON.stringify(first).includes(FAKE_DEVICE.localKey), "never the vacuum's id or key");
  assert.equal(other.supported, false, "a B01 vacuum is listed as not supported, never sent anything");
  assert.deepEqual(fake.state.commands.map((item: { method: string }) => item.method), ["get_status", "get_room_mapping", "get_clean_summary"]);

  // Within 30 seconds nothing more reaches the vacuum.
  clock += 20_000;
  await readVacuums(HOUSEHOLD, deps);
  assert.equal(fake.state.commands.length, 3, "cached for 30 s");
  clock += 15_000;
  await readVacuums(HOUSEHOLD, deps);
  assert.deepEqual(fake.state.commands.slice(3).map((item: { method: string }) => item.method), ["get_status"], "then only the status (rooms and the summary are kept 10 minutes)");

  // Commands, with an adults-only Activity item each.
  const actor = { memberId: 7, label: null };
  let result = await runVacuumCommand(HOUSEHOLD, { key: rosie.key }, "rooms", ["kitchen", "Living Room"], actor, deps);
  assert.deepEqual(result, { ok: true, action: "rooms", name: "Rosie", rooms: ["Kitchen", "Living Room"], onlyOne: true });
  assert.deepEqual(fake.state.commands.at(-1), { method: "app_segment_clean", params: [{ segments: [16, 18] }] });
  assert.deepEqual(activity.at(-1), { householdId: HOUSEHOLD, kind: "vacuum.started", actor, target: "the Kitchen and Living Room", detail: null, groupKey: `rooms:${rosie.key}` });
  clock += 31_000;
  const cleaning = await readVacuums(HOUSEHOLD, deps);
  assert.equal(cleaning.vacuums[0].text, "Cleaning the Kitchen and Living Room");

  result = await runVacuumCommand(HOUSEHOLD, { key: rosie.key }, "pause", [], actor, deps);
  assert.equal(result.ok, true);
  assert.equal(fake.state.commands.at(-1).method, "app_pause");
  assert.equal(activity.at(-1)!.kind, "vacuum.paused");
  // Start after a paused room clean carries on with those rooms, as the Roborock app does.
  clock += 31_000;
  await readVacuums(HOUSEHOLD, deps);
  result = await runVacuumCommand(HOUSEHOLD, { name: null }, "start", [], actor, deps);
  assert.equal(fake.state.commands.at(-1).method, "resume_segment_clean");
  assert.deepEqual(result, { ok: true, action: "start", name: "Rosie", rooms: ["Kitchen", "Living Room"], onlyOne: true });
  result = await runVacuumCommand(HOUSEHOLD, { name: "rosie" }, "home", [], actor, deps);
  assert.equal(fake.state.commands.at(-1).method, "app_charge");
  assert.equal(activity.at(-1)!.kind, "vacuum.sent_home");
  // Idle, Start is the whole house.
  fake.state.robot = { state: 8, battery: 90, error: 0, inCleaning: 0 };
  clock += 31_000;
  await readVacuums(HOUSEHOLD, deps);
  await runVacuumCommand(HOUSEHOLD, { name: null }, "start", [], actor, deps);
  assert.equal(fake.state.commands.at(-1).method, "app_start");

  // A room it doesn't know: nothing is sent.
  const sent = fake.state.commands.length;
  result = await runVacuumCommand(HOUSEHOLD, { name: null }, "rooms", ["garage"], actor, deps);
  assert.deepEqual(result, { ok: false, problem: "unknown_room", rooms: ["Kitchen", "Hallway", "Living Room"] });
  assert.equal(fake.state.commands.length, sent);
  // An unknown key, the unsupported vacuum: nothing is sent.
  assert.deepEqual(await runVacuumCommand(HOUSEHOLD, { key: "not-a-real-key-000000" }, "start", [], actor, deps), { ok: false, problem: "no_vacuum", names: undefined });
  assert.equal((await runVacuumCommand(HOUSEHOLD, { key: other.key }, "start", [], actor, deps)).ok, false);
  assert.equal(fake.state.commands.length, sent);
  // A method that isn't allowed never leaves, even asked directly.
  await assert.rejects(roborockRpc(HOUSEHOLD, login, FAKE_DEVICE.duid, "app_rc_move" as never), isProblem("not_allowed"));
  await assert.rejects(roborockRpc(HOUSEHOLD, login, FAKE_DEVICE.duid, "get_map_v1" as never), isProblem("not_allowed"));
  await assert.rejects(roborockRpc(HOUSEHOLD, login, "fakeDuid0002", "get_status"), isProblem("not_supported"));
  await assert.rejects(roborockRpc(HOUSEHOLD, login, "someone-elses-vacuum", "get_status"), isProblem("not_allowed"));
  assert.equal(fake.state.commands.length, sent);
  // Every method the vacuum ever got is on the list.
  for (const item of fake.state.commands as Array<{ method: string }>) assert.ok((VACUUM_COMMANDS as readonly string[]).includes(item.method), item.method);

  // Homie's names and rooms come from what HomeHub has, never the vacuum.
  const before = fake.state.commands.length;
  assert.deepEqual(await vacuumVoiceInfo(HOUSEHOLD, deps), [{ name: "Rosie", rooms: ["Kitchen", "Hallway", "Living Room"] }]);
  assert.equal(fake.state.commands.length, before);

  // The vacuum refusing, and not answering.
  fake.state.mode = "refuses";
  assert.deepEqual(await runVacuumCommand(HOUSEHOLD, { name: null }, "pause", [], actor, deps), { ok: false, problem: "vacuum_refused" });
  fake.state.mode = "silent";
  clock += 31_000;
  const connectsBeforeSilence = fake.state.mqttConnects;
  const silent = await readVacuums(HOUSEHOLD, deps);
  assert.equal(silent.vacuums[0].text, "Not answering");
  assert.equal(silent.vacuums[0].battery, null);
  // No answer may mean a dead connection: the next request connects afresh…
  fake.state.mode = "ok";
  clock += 31_000;
  assert.equal((await readVacuums(HOUSEHOLD, deps)).vacuums[0].text === "Not answering", false);
  assert.equal(fake.state.mqttConnects, connectsBeforeSilence + 1, "a fresh connection after no answer");
  // …but at most once in 5 minutes, so an unplugged vacuum doesn't mean a reconnect every read.
  fake.state.mode = "silent";
  clock += 31_000;
  await readVacuums(HOUSEHOLD, deps);
  fake.state.mode = "ok";
  clock += 31_000;
  await readVacuums(HOUSEHOLD, deps);
  assert.equal(fake.state.mqttConnects, connectsBeforeSilence + 1, "the same connection again within 5 minutes");

  // Homie never waits on a slow Roborock: the last reading, marked old, within the deadline.
  fake.state.mode = "silent";
  clock += 31_000;
  const askedAt = Date.now();
  const quick = await readVacuumsWithin(HOUSEHOLD, 300, deps);
  assert.ok(Date.now() - askedAt < 1_000, "answers within the deadline");
  assert.equal(quick.stale, true);
  assert.equal(quick.status, "ok");
  assert.notEqual(quick.vacuums[0].battery, null, "the last good reading");
  await wait(1_700); // the slow reading finishes in the background
  fake.state.mode = "ok";
  clock += 31_000;
  const prompt = await readVacuumsWithin(HOUSEHOLD, 4_000, deps);
  assert.equal(prompt.stale, false, "a reading that comes in time is used");

  // Wall-screen limits: 4 a minute, 20 a day.
  const wallNow = Date.now();
  for (let i = 0; i < 4; i++) assert.equal(takeWallVacuumCommand(77, wallNow + i), true);
  assert.equal(takeWallVacuumCommand(77, wallNow + 10), false, "5th in a minute");
  for (let i = 0; i < 16; i++) assert.equal(takeWallVacuumCommand(77, wallNow + 60_000 * (i + 1) + 1_000), true);
  assert.equal(takeWallVacuumCommand(77, wallNow + 60_000 * 30), false, "21st in a day");
  assert.equal(takeWallVacuumCommand(78, wallNow), true, "per household");

  // The broker refusing while the sign-in API still takes the login: Roborock's rate limit, not a dead login.
  forgetVacuums(HOUSEHOLD);
  fake.state.mode = "mqtt_unauthorized";
  clock += 31_000;
  const limited = await readVacuums(HOUSEHOLD, deps);
  assert.equal(stored!.needsReconnect, false, "a 135 alone never marks the login dead");
  assert.notEqual(limited.status, "reconnect");
  // Held off: the next look doesn't even connect.
  const connects = fake.state.mqttConnects;
  clock += 31_000;
  await readVacuums(HOUSEHOLD, deps);
  assert.equal(fake.state.mqttConnects, connects, "backs off after the broker says no");

  // A refused login: needs_reconnect, and nothing more is sent.
  resetRoborockLimits();
  forgetVacuums(HOUSEHOLD);
  fake.state.mode = "revoked";
  clock += 31_000;
  const revoked = await readVacuums(HOUSEHOLD, deps);
  assert.equal(revoked.status, "reconnect");
  assert.equal(stored!.needsReconnect, true, "a refused login sets needs_reconnect");
  const afterRevoke = fake.state.requests.length + fake.state.mqttConnects;
  clock += 31_000;
  assert.equal((await readVacuums(HOUSEHOLD, deps)).status, "reconnect");
  assert.deepEqual(await runVacuumCommand(HOUSEHOLD, { name: null }, "start", [], actor, deps), { ok: false, problem: "reconnect" });
  assert.equal(fake.state.requests.length + fake.state.mqttConnects, afterRevoke, "nothing is sent until a parent reconnects");
  assert.ok(problems.every(item => /^[a-z_]+:[a-z_]+$/.test(item)), "problems are codes only");

  // Connection health lists Roborock.
  assert.ok(CONNECTION_CHECKS.some(entry => entry.id === "roborock" && entry.settingsSection === "connections#roborock" && entry.screenFeature === null));
  const fakeReader = { select: () => ({ from: () => ({ where: () => ({ limit: async () => [{ needsReconnect: true }] }) }) }) } as never;
  const found = await connectionProblems(HOUSEHOLD, { checks: CONNECTION_CHECKS.filter(entry => entry.id === "roborock"), ex: fakeReader });
  assert.deepEqual(found.map(item => [item.id, item.problem, item.message]), [["roborock", "reconnect", "Roborock needs you to sign in again"]]);
  const missing = { select: () => ({ from: () => ({ where: () => ({ limit: async () => { throw Object.assign(new Error("relation does not exist"), { code: "42P01" }); } }) }) }) } as never;
  assert.deepEqual(await connectionProblems(HOUSEHOLD, { checks: CONNECTION_CHECKS.filter(entry => entry.id === "roborock"), ex: missing }), [], "before 0139 there's nothing to report");
} finally {
  forgetRoborockSession(HOUSEHOLD);
  resetVacuums();
  await fake.close();
}

// ── Roborock refusing codes: HomeHub holds off signing in, server-wide ──────
{
  const HOUR = 3_600_000;
  const DAY = 24 * HOUR;
  assert.equal(CODE_HOLD_FIRST_MS, 2 * HOUR);
  assert.equal(CODE_HOLD_MAX_MS, DAY);
  const fake = await startFakeRoborock();
  process.env.ROBOROCK_IOT_URL = fake.url;
  const failed = (run: () => Promise<unknown>) => run().then(() => assert.fail("expected a refusal"), (err: unknown) => {
    assert.ok(err instanceof RoborockError, String(err));
    return err;
  });
  try {
    // A 9002 holds every sign-in request for 2 hours.
    resetRoborockLimits();
    fake.state.mode = "too_many_codes";
    const refusedAt = Date.now();
    const refused = await failed(() => paced(() => requestRoborockCode(FAKE_EMAIL)));
    assert.equal(refused.problem, "too_many_codes");
    assert.equal(refused.code, 9002);
    assert.equal(refused.hold?.problem, "too_many_codes");
    assert.equal(refused.hold?.ms, 2 * HOUR);
    assert.equal(refused.held, false);
    assert.ok(refused.hold!.until >= refusedAt + 2 * HOUR && refused.hold!.until <= Date.now() + 2 * HOUR, "2 hours from the refusal");
    assert.deepEqual(roborockCodeHold(), refused.hold);
    // A try during it never reaches Roborock, neither asking for a code nor using one. These come
    // straight after the refused one, so they'd be rate_limited had they got as far as takeSignIn.
    fake.state.mode = "ok";
    const asked = fake.state.requests.length;
    for (let i = 0; i < 3; i++) {
      const held = await failed(() => requestRoborockCode(FAKE_EMAIL));
      assert.equal(held.problem, "too_many_codes", "held, not rate_limited");
      assert.equal(held.code, null, "nothing was asked of Roborock");
      assert.equal(held.held, true);
      assert.deepEqual(held.hold, refused.hold);
    }
    const heldSignIn = await failed(() => signInWithRoborockCode({ baseUrl: fake.url, country: "US", countryCode: "1", clientId: "held" }, FAKE_EMAIL, FAKE_CODE, HOUSEHOLD));
    assert.equal(heldSignIn.problem, "too_many_codes");
    assert.equal(heldSignIn.code, null);
    assert.equal(fake.state.requests.length, asked, "nothing reaches Roborock while codes are held");
    assert.equal(fake.state.codesSent + fake.state.signIns, 0);
    // A hold that begins while a sign-in is on its way (another refused meanwhile) stops it before the code is asked for or used.
    resetRoborockLimits();
    let from = fake.state.requests.length;
    const asking = requestRoborockCode(FAKE_EMAIL);
    holdRoborockCodes("too_many_codes");
    assert.equal((await failed(() => asking)).code, null);
    assert.deepEqual(fake.state.requests.slice(from), ["POST /api/v1/getUrlByEmail"], "the code itself is never asked for");
    resetRoborockLimits();
    const emailedFirst = await paced(() => requestRoborockCode(FAKE_EMAIL));
    await wait(1_050);
    from = fake.state.requests.length;
    const using = signInWithRoborockCode(emailedFirst, FAKE_EMAIL, FAKE_CODE, HOUSEHOLD);
    holdRoborockCodes("too_many_codes");
    assert.equal((await failed(() => using)).code, null);
    assert.ok(!fake.state.requests.slice(from).includes("POST /api/v4/auth/email/login/code"), "the code is never used");
    assert.equal(fake.state.signIns, 0);

    // Each 9002 after a hold ends doubles it, up to a day; one already on its way while held doesn't.
    resetRoborockLimits();
    let at = Date.UTC(2026, 11, 24, 15);
    const lengths: number[] = [];
    for (let i = 0; i < 6; i++) {
      const hold = holdRoborockCodes("too_many_codes", at);
      lengths.push(hold.ms / HOUR);
      assert.equal(hold.until, at + hold.ms);
      assert.equal(holdRoborockCodes("too_many_codes", at + 1_000).ms, hold.ms, "a refusal while held doesn't double it");
      const end = roborockCodeHold(at + 1_000)!.until;
      assert.ok(roborockCodeHold(end - 1), "held until its end");
      assert.equal(roborockCodeHold(end), null, "and over then");
      at = end + 60_000;
    }
    assert.deepEqual(lengths, [2, 4, 8, 16, 24, 24]);

    // A 3011 (no more code emails today) holds a day.
    resetRoborockLimits();
    fake.state.mode = "too_many_codes_today";
    const daily = await failed(() => paced(() => requestRoborockCode(FAKE_EMAIL)));
    assert.equal(daily.problem, "too_many_codes_today", "its own problem, not login_changed");
    assert.equal(daily.code, 3011);
    assert.equal(daily.hold?.problem, "too_many_codes_today");
    assert.equal(daily.hold?.ms, DAY);
    assert.deepEqual(roborockCodeHold(), daily.hold);
    assert.equal(holdRoborockCodes("too_many_codes", daily.hold!.until + 1).ms, DAY, "a 9002 after it doubles from a day: still a day");

    // A 9002 when the emailed code is used holds too.
    resetRoborockLimits();
    fake.state.mode = "ok";
    const emailed = await paced(() => requestRoborockCode(FAKE_EMAIL));
    fake.state.mode = "login_too_many_codes";
    const loginRefused = await failed(() => paced(() => signInWithRoborockCode(emailed, FAKE_EMAIL, FAKE_CODE, HOUSEHOLD)));
    assert.equal(loginRefused.problem, "too_many_codes");
    assert.equal(loginRefused.code, 9002);
    assert.equal(loginRefused.hold?.ms, 2 * HOUR);
    assert.deepEqual(roborockCodeHold(), loginRefused.hold);

    // A code sent successfully clears it, and starts the doubling over.
    resetRoborockLimits();
    const ended = holdRoborockCodes("too_many_codes", holdRoborockCodes("too_many_codes", Date.now() - 7 * HOUR).until + 60_000);
    assert.equal(ended.ms, 4 * HOUR, "two holds, both over by now");
    assert.equal(roborockCodeHold(), null);
    fake.state.mode = "ok";
    const sentBefore = fake.state.codesSent;
    await paced(() => requestRoborockCode(FAKE_EMAIL));
    assert.equal(fake.state.codesSent, sentBefore + 1);
    assert.equal(holdRoborockCodes("too_many_codes").ms, 2 * HOUR, "2 hours again (8 without the code sent)");

    // A code sent while a hold begins (another refusal comes back first) leaves that hold, and the doubling, in place.
    resetRoborockLimits();
    holdRoborockCodes("too_many_codes", holdRoborockCodes("too_many_codes", Date.now() - 7 * HOUR).until + 60_000);
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const answer = await realFetch(input, init);
      if (String(input instanceof URL ? input.href : input).includes("/api/v4/email/code/send")) holdRoborockCodes("too_many_codes");
      return answer;
    }) as typeof fetch;
    try {
      await paced(() => requestRoborockCode(FAKE_EMAIL));
    } finally {
      globalThis.fetch = realFetch;
    }
    assert.equal(roborockCodeHold()?.ms, 8 * HOUR, "the hold begun meanwhile stays (after 2 and 4 hours: 8)");
    assert.equal((await failed(() => requestRoborockCode(FAKE_EMAIL))).code, null, "and holds the next try");

    // Roborock's own slow-downs when a code is asked for or used, its HTTP 429 and a robot check, hold off like a 9002.
    for (const [mode, step, problem] of [
      ["too_many_requests", "send", "too_many_requests"],
      ["code_robot_check", "send", "robot_check"],
      ["login_too_many_requests", "login", "too_many_requests"],
      ["login_robot_check", "login", "robot_check"],
    ] as const) {
      resetRoborockLimits();
      fake.state.mode = "ok";
      const emailedForLogin = step === "login" ? await paced(() => requestRoborockCode(FAKE_EMAIL)) : null;
      fake.state.mode = mode;
      const slowed = await failed(() => paced<unknown>(() => (emailedForLogin ? signInWithRoborockCode(emailedForLogin, FAKE_EMAIL, FAKE_CODE, HOUSEHOLD) : requestRoborockCode(FAKE_EMAIL))));
      assert.equal(slowed.problem, problem, mode);
      assert.equal(slowed.code, problem === "too_many_requests" ? 429 : 200, `${mode}: Roborock's own answer`);
      assert.equal(slowed.hold?.problem, problem, mode);
      assert.equal(slowed.hold?.ms, 2 * HOUR, mode);
      assert.equal(slowed.held, false, `${mode}: Roborock was asked`);
      assert.deepEqual(roborockCodeHold(), slowed.hold, mode);
      fake.state.mode = "ok";
      const sentSoFar = fake.state.requests.length;
      assert.equal((await failed(() => requestRoborockCode(FAKE_EMAIL))).code, null, `${mode}: held`);
      assert.equal(fake.state.requests.length, sentSoFar, `${mode}: nothing sent while held`);
    }
    assert.equal(fake.state.signIns, 0);

    // They share the 9002's ladder: each after a hold ends doubles it. One already on its way leaves the hold
    // as it is; a 3011 makes it a day.
    resetRoborockLimits();
    const t0 = Date.UTC(2026, 11, 24, 15);
    const ladder = [holdRoborockCodes("too_many_codes", t0)];
    ladder.push(holdRoborockCodes("too_many_requests", ladder[0].until + 60_000));
    ladder.push(holdRoborockCodes("robot_check", ladder[1].until + 60_000));
    assert.deepEqual(ladder.map(hold => [hold.problem, hold.ms / HOUR]), [["too_many_codes", 2], ["too_many_requests", 4], ["robot_check", 8]]);
    const latest = ladder[2];
    assert.deepEqual(holdRoborockCodes("too_many_requests", latest.until - HOUR), latest, "already on its way: the hold stands");
    const day = holdRoborockCodes("too_many_codes_today", latest.until - HOUR);
    assert.deepEqual([day.problem, day.until], ["too_many_codes_today", latest.until - HOUR + DAY]);

    // Never at getUrlByEmail, and never HomeHub's own pace.
    resetRoborockLimits();
    fake.state.mode = "url_too_many_requests";
    const urlSlowed = await failed(() => paced(() => requestRoborockCode(FAKE_EMAIL)));
    assert.deepEqual([urlSlowed.problem, urlSlowed.code, urlSlowed.hold], ["rate_limited", 429, null]);
    assert.equal(roborockCodeHold(), null, "a 429 at getUrlByEmail doesn't hold codes");
    fake.state.mode = "ok";
    resetRoborockLimits();
    await paced(() => requestRoborockCode(FAKE_EMAIL));
    const paceRefused = await failed(() => requestRoborockCode(FAKE_EMAIL));
    assert.deepEqual([paceRefused.problem, paceRefused.code, paceRefused.hold], ["rate_limited", null, null], "HomeHub's own pace");
    assert.equal(roborockCodeHold(), null, "HomeHub's own pace never holds codes");

    // The routes, over HTTP: the refusal says until when, GET says so too, and while
    // held Connect sends nothing and spends none of the household's tries.
    resetRoborockLimits();
    setRoborockRouteReadsForTests({ ready: async () => true, connection: async () => null });
    const logged: Array<Record<string, unknown>> = [];
    let admin = true;
    const app = express();
    app.use(express.json());
    app.use((req, res, next) => {
      res.locals.homeHubScope = { householdId: HOUSEHOLD, role: "family", isAdmin: admin, clerkId: "user_admin", linkedFamilyMemberId: 1, propertyIds: [] };
      const log = (fields: Record<string, unknown>) => { logged.push(fields); };
      (req as unknown as { log: Record<string, unknown> }).log = { info: log, warn: log, error: log };
      next();
    });
    app.use(roborockRouter);
    const server = app.listen(0);
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    type Answer = { problem?: string; error?: string; id?: string; codeHold?: { problem: string; until: string } | null };
    const post = async (route: string, body: unknown) => {
      const response = await fetch(`${base}${route}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      return { status: response.status, body: await response.json() as Answer };
    };
    const codeHoldNow = async () => ((await (await fetch(`${base}/roborock/connection`)).json()) as Answer).codeHold;
    try {
      assert.equal(await codeHoldNow(), null, "nothing held, nothing said");
      fake.state.mode = "too_many_codes";
      const refusal = await post("/roborock/connection/code", { email: FAKE_EMAIL });
      assert.equal(refusal.status, 429);
      assert.equal(refusal.body.problem, "too_many_codes");
      assert.equal(refusal.body.error, "Roborock is refusing new codes right now. Try once more in about 2 hours.");
      assert.equal(refusal.body.codeHold?.problem, "too_many_codes");
      const until = Date.parse(refusal.body.codeHold!.until);
      assert.equal(new Date(until).toISOString(), refusal.body.codeHold!.until, "the hold's end, as ISO");
      const precise = roborockCodeHold()!.until;
      assert.ok(until % 60_000 === 0 && until >= precise && until < precise + 60_000, "rounded up to the minute");
      assert.ok(until - Date.now() > 2 * HOUR - 10_000 && until - Date.now() <= 2 * HOUR + 60_000, "about 2 hours from now");
      assert.deepEqual(await codeHoldNow(), refusal.body.codeHold, "GET /roborock/connection says until when");
      admin = false;
      assert.equal(await codeHoldNow(), null, "other parents aren't told: only admins connect");
      admin = true;
      assert.deepEqual(logged.at(-1), { outcome: "too_many_codes", roborockCode: 9002, holdMinutes: 120, ms: logged.at(-1)!.ms });
      // Pressed again, more often than the household's 5 tries per 15 minutes: the same answer every time.
      fake.state.mode = "ok";
      const sent = fake.state.requests.length;
      for (let i = 0; i < 6; i++) {
        const again = await post("/roborock/connection/code", { email: FAKE_EMAIL });
        assert.equal(again.status, 429);
        assert.equal(again.body.problem, "too_many_codes", "held, never rate_limited");
        assert.deepEqual(again.body.codeHold, refusal.body.codeHold);
      }
      assert.equal(fake.state.requests.length, sent, "nothing reaches Roborock while codes are held");
      assert.deepEqual(logged.at(-1), { outcome: "held", holdMinutes: 120 });
      // A code already emailed isn't sent either; that sign-in starts over once the hold ends.
      resetRoborockLimits();
      const started = await post("/roborock/connection/code", { email: FAKE_EMAIL });
      assert.equal(started.status, 200);
      holdRoborockCodes("too_many_codes_today");
      const signIns = fake.state.signIns;
      const heldFinish = await post("/roborock/connection", { id: started.body.id, code: FAKE_CODE });
      assert.equal(heldFinish.status, 429);
      assert.equal(heldFinish.body.problem, "too_many_codes_today");
      assert.equal(heldFinish.body.error, "Roborock won't send any more codes today. Try once more in about 24 hours.");
      assert.equal(fake.state.signIns, signIns, "the code wasn't used");
      assert.deepEqual(logged.at(-1), { outcome: "held", holdMinutes: 1440 });
      resetRoborockLimits();
      assert.equal(await codeHoldNow(), null, "GET says when nothing is held");
      assert.equal((await post("/roborock/connection", { id: started.body.id, code: FAKE_CODE })).status, 410, "that sign-in is gone");
      // Roborock's own 429 has its own words, not HomeHub's "Too many tries".
      fake.state.mode = "too_many_requests";
      const slowed = await post("/roborock/connection/code", { email: FAKE_EMAIL });
      assert.equal(slowed.status, 429);
      assert.equal(slowed.body.problem, "too_many_requests");
      assert.equal(slowed.body.error, "Roborock asked HomeHub to slow down. Try once more in about 2 hours.");
      assert.equal(slowed.body.codeHold?.problem, "too_many_requests");
      assert.deepEqual(logged.at(-1), { outcome: "too_many_requests", roborockCode: 429, holdMinutes: 120, ms: logged.at(-1)!.ms });
      // A robot check keeps its own words; the hold says when to try once more.
      resetRoborockLimits();
      fake.state.mode = "code_robot_check";
      const checked = await post("/roborock/connection/code", { email: FAKE_EMAIL });
      assert.equal(checked.status, 422);
      assert.equal(checked.body.error, "Roborock wants a robot check that HomeHub can't do. Try again later; HomeHub won't try to get around it.");
      assert.equal(checked.body.codeHold?.problem, "robot_check");
      assert.deepEqual(await codeHoldNow(), checked.body.codeHold);
      fake.state.mode = "ok";
      assert.ok(!JSON.stringify(logged).includes(FAKE_EMAIL) && !JSON.stringify(logged).includes(FAKE_CODE), "the log never has the email or the code");
    } finally {
      server.close();
      setRoborockRouteReadsForTests(null);
    }
  } finally {
    resetRoborockLimits();
    await fake.close();
  }
}

// ── routes: who may do what (the guard is each route's first line) ──────────
{
  const routes = read("routes/roborock.ts");
  const guards = [...routes.matchAll(/^router\.(\w+)\("([^"]+)", async \(req, res\) => \{\n  const scope = (require\w+)\(res\);/gm)].map(match => `${match[1]} ${match[2]} ${match[3]}`);
  assert.deepEqual(guards.sort(), [
    "delete /roborock/connection requireAdmin",
    "get /roborock/connection requireParent",
    "get /roborock/vacuums requireParent",
    "post /roborock/connection requireAdmin",
    "post /roborock/connection/code requireAdmin",
    "post /roborock/vacuums/:key/command requireParent",
  ]);
  assert.equal([...routes.matchAll(/^router\.\w+\(/gm)].length, 6, "no other route");
  assert.doesNotMatch(code(routes), /\/kiosk/, "nothing for the wall screen here");
  assert.match(routes, /scope\.role !== "family" \|\| !\(scope\.isAdmin \|\| isApprovedLinkedAdultScope\(scope\)\)/, "parents only: never cleaners or kids' accounts");
  assert.match(routes, /scope\.role !== "family" \|\| !scope\.isAdmin/);
  // The code is never stored: the pending step holds Roborock's region and the email, in memory, 10 minutes.
  assert.doesNotMatch(routes, /saveRoborockConnection\([^)]*code/);
}

const _unused: RoborockLogin | null = null;
void _unused;
console.log("roborock client tests passed");
