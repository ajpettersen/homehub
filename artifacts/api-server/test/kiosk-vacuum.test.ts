// The kitchen wall screen's vacuum pop-up (GET /api/kiosk/vacuum and its
// Pause, Resume and Send home): home screens only, only vacuums that are
// going, nothing Roborock-shaped, the wall's allowance shared with voice, no
// new Roborock methods, and the read cadence (status only, every 5 minutes
// idle, 45 s while going, for at most 3 hours in one go).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { WALL_VACUUM_ACTIONS, wallScreenName, wallVacuumWords } from "../src/lib/kioskVacuum";
import { VACUUM_COMMANDS } from "../src/lib/roborockProtocol";
import {
  RoborockError, SESSION_IDLE_MS, SESSION_WALL_IDLE_MS, forgetRoborockSession, refreshRoborockHome, roborockRpc, sessionStaysOpen,
  setRoborockRpcTimeout, type RoborockLogin,
} from "../src/lib/roborockClient";
import type { RoborockLoginStore, StoredRoborockLogin } from "../src/lib/roborockConnection";
import type { VacuumStatus } from "../src/lib/vacuumState";
import {
  WALL_ACTIVE_FOR_MS, WALL_ACTIVE_READ_MS, WALL_AFTER_COMMAND_MS, WALL_IDLE_READ_MS, WALL_KEEPS_SESSION_MS, WALL_STALE_MS,
  readVacuums, readVacuumsForWall, resetVacuums, runVacuumCommand, runWallVacuumCommand, takeWallVacuumCommand, vacuumKey,
  type VacuumDeps,
} from "../src/lib/vacuums";
import { WALL_SCREEN } from "../src/lib/householdActivity";
// @ts-expect-error a plain .mjs helper shared with scripts/fake-roborock.mjs
import { FAKE_DEVICE, FAKE_HOME_ID, FAKE_RRIOT, FAKE_TOKEN, startFakeRoborock } from "./fakeRoborock.mjs";

const src = path.resolve("src");
const read = (file: string) => readFileSync(path.join(src, file), "utf8");
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"])\/\/.*$/gm, "$1");
const status = (state: number, inCleaning = 0, errorCode = 0, battery = 80): VacuumStatus => ({ state, battery, errorCode, inCleaning });

// ── what the pop-up shows, from a reading ─────────────────────────────────────
assert.equal(wallVacuumWords(null), null);
assert.equal(wallVacuumWords(status(8)), null, "charging after a clean: not going");
assert.equal(wallVacuumWords(status(100)), null, "docked");
assert.equal(wallVacuumWords(status(8, 0, 0, 100)), null);
assert.equal(wallVacuumWords(status(3)), null, "idle off the dock isn't going");
assert.equal(wallVacuumWords(status(101)), null, "offline");
assert.equal(wallVacuumWords(status(14)), null, "updating");
assert.equal(wallVacuumWords(status(28)), null, "the camera's call mode is never shown");
assert.equal(wallVacuumWords(status(23)), null, "washing its mop after the clean finished: done");
assert.deepEqual(wallVacuumWords(status(5, 1)), { battery: 80, rooms: [], help: null, phase: "cleaning", can: ["pause", "home"] });
assert.deepEqual(wallVacuumWords(status(18, 3), ["Kitchen", "Hallway"])?.rooms, ["Kitchen", "Hallway"], "a room clean HomeHub asked for names its rooms");
assert.deepEqual(wallVacuumWords(status(5, 1), ["Kitchen"])?.rooms, [], "a whole-house clean names no rooms, whatever was asked before");
assert.deepEqual(wallVacuumWords(status(10, 3))?.can, ["resume", "home"], "a paused room clean can carry on");
assert.deepEqual(wallVacuumWords(status(10, 1))?.can, ["resume", "home"], "a paused whole-house clean too");
assert.deepEqual(wallVacuumWords(status(10, 0))?.can, ["home"], "paused with no clean under way: Resume would be a new clean, so only Send home");
assert.deepEqual(wallVacuumWords(status(6, 0)), { battery: 80, rooms: [], help: null, phase: "returning", can: [] });
assert.equal(wallVacuumWords(status(23, 1))?.phase, "washing", "a mid-clean mop wash keeps the clean going (no pop-up coming and going)");
assert.equal(wallVacuumWords(status(22, 3))?.phase, "emptying");
assert.equal(wallVacuumWords(status(8, 1))?.phase, "charging", "charging to carry on");
assert.deepEqual(wallVacuumWords(status(12, 0, 5)), { battery: 80, rooms: [], help: "its main brush is jammed", phase: "stuck", can: ["home"] });
assert.deepEqual(wallVacuumWords(status(8, 0, 38))?.can, [], "a problem at the dock: Send home means nothing there");
assert.equal(wallVacuumWords(status(9))?.help, "it can't charge");
assert.equal(wallVacuumWords(status(12, 0, 999))?.help, "it needs help", "an error HomeHub has no words for: never its code");
assert.ok(!JSON.stringify(wallVacuumWords(status(12, 0, 27))).match(/\b27\b/), "never the error code");
assert.deepEqual(WALL_VACUUM_ACTIONS, ["pause", "resume", "home"], "no start or rooms from the wall screen");

// Roborock's own names, cleaned for the screen.
assert.equal(wallScreenName("  Rosie\u200b  the\tRobot "), "Rosie the Robot", "invisible and control characters out, spaces squeezed");
assert.equal(wallScreenName("<b>Rosie</b>"), "b Rosie /b");
assert.equal(wallScreenName("Visit evil.example"), null, "a link-shaped name isn't shown");
assert.equal(wallScreenName("https://x"), null);
assert.equal(wallScreenName("rosie@example"), null);
assert.equal(wallScreenName("\u202e\u200d"), null, "nothing left");
assert.equal(wallScreenName("x".repeat(80))?.length, 40, "capped");
assert.equal(wallScreenName(42), null);
assert.deepEqual(wallVacuumWords(status(18, 3), ["Kitchen\u200b", "go to evil.example", "Living  Room"])?.rooms, ["Kitchen", "Living Room"]);

// ── the route: home screens only, only these four, no start ──────────────────
const route = read("routes/kioskVacuum.ts");
const handlers = [...route.matchAll(/router\.(get|post|put|patch|delete)\(\s*"([^"]+)"\s*,\s*(\w+)/g)].map(match => `${match[1]} ${match[2]} ${match[3]}`);
assert.deepEqual(handlers, [
  "get /kiosk/vacuum requireKioskPairing",
  "post /kiosk/vacuum/:key/pause requireKioskPairing",
  "post /kiosk/vacuum/:key/resume requireKioskPairing",
  "post /kiosk/vacuum/:key/home requireKioskPairing",
], "status, pause, resume and send home, home screens only (requireKioskPairing never lets the gym screen in)");
assert.match(read("lib/kioskAccess.ts"), /export const requireKioskPairing = requireKioskScreen\(HOME_SCREEN_ONLY\)/);
assert.match(read("lib/kioskAccess.ts"), /HOME_SCREEN_ONLY[^=]*=\s*\["home"\]/);
assert.match(read("routes/index.ts"), /router\.use\(kioskVacuumRouter\);/);
assert.doesNotMatch(code(route), /"start"|"rooms"|runVacuumCommand\(/, "the route can't start a clean or clean rooms");
assert.match(code(route), /runWallVacuumCommand\(scope\.householdId, key, action, WALL_SCREEN, \(\) => takeWallVacuumCommand\(scope\.householdId\)\)/, "the allowance goes with the command");
{
  const wall = code(read("lib/vacuums.ts"));
  const body = wall.slice(wall.indexOf("export async function runWallVacuumCommand"));
  assert.ok(body.indexOf("not_now") < body.indexOf("take()") && body.indexOf("take()") < body.indexOf("runVacuumCommand("), "spent only once the tap can be done, and before anything reaches the vacuum");
}
// Nothing here talks to Roborock except through lib/vacuums.ts, and only allowed commands are named.
for (const file of ["routes/kioskVacuum.ts", "lib/kioskVacuum.ts"]) {
  const body = code(read(file));
  assert.doesNotMatch(body, /from "\.\.?\/(?:lib\/)?roborock(?:Client|Protocol|Mqtt|Connection)"/, `${file} goes through lib/vacuums.ts`);
  for (const [, word] of body.matchAll(/["'`]((?:app|get|set|upd|del|save|load|start|stop|resume|test|enable|disable|reset|change|switch|sync|retry)_[a-z0-9_]+)["'`]/g)) {
    assert.ok((VACUUM_COMMANDS as readonly string[]).includes(word), `${file} names a command that isn't allowed: ${word}`);
  }
  assert.doesNotMatch(body, /map_v1|get_map|camera|video|snapshot|set_dnd|firmware/i, `${file} stays away from the map, cameras and settings`);
}
// Logs: the action, an outcome code, milliseconds and an error's name. Never a vacuum, a key or a room.
for (const call of code(route).matchAll(/req\.log\.\w+\(\{([^}]*)\}/g)) {
  for (const [, key] of call[1].matchAll(/(?:^|,)\s*(\w+)\s*(?=[:,]|$)/g)) assert.ok(["action", "outcome", "ms", "reason"].includes(key), `the route logs ${key}`);
}
assert.doesNotMatch(code(route), /req\.log\.\w+\(\s*err/, "never an error object");
// Voice and the buttons spend one allowance.
assert.match(read("routes/kioskVoice.ts"), /takeWallVacuumCommand\(scope\.householdId\)/);
assert.match(route, /takeWallVacuumCommand\(scope\.householdId\)/);
// The gym screen never asks.
for (const file of ["components/kiosk/KioskGymScreen.tsx", "pages/WorkoutScreen.tsx"]) {
  try {
    assert.doesNotMatch(readFileSync(path.resolve("../home-hub-web/src", file), "utf8"), /kiosk\/vacuum|useKioskVacuum/, `${file} has no vacuum`);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
}

// ── reads and commands, with a stand-in vacuum ───────────────────────────────
const HOUSEHOLD = 4_242;
let clock = Date.UTC(2026, 11, 24, 12);
const robot = { state: 8, battery: 100, error: 0, inCleaning: 0 };
const calls: Array<{ method: string; params: unknown[]; at?: number }> = [];
let failWith: RoborockError | null = null;
const fakeRpc = (async (_household: number, _login: RoborockLogin, duid: string, method: string, params: unknown[] = []) => {
  assert.ok((VACUUM_COMMANDS as readonly string[]).includes(method), `only allowed methods: ${method}`);
  assert.equal(duid, "duid-rosie");
  calls.push({ method, params, at: clock });
  if (failWith) throw failWith;
  switch (method) {
    case "get_status": return [{ state: robot.state, battery: robot.battery, error_code: robot.error, in_cleaning: robot.inCleaning }];
    case "get_room_mapping": return [[16, "11", 14], [17, "12", 14]];
    case "get_clean_summary": return { records: [clock / 1000 - 3600] };
    case "app_pause": robot.state = 10; return ["ok"];
    case "app_charge": robot.state = 6; robot.inCleaning = 0; return ["ok"];
    case "app_start": robot.state = 5; if (robot.inCleaning === 0) robot.inCleaning = 1; return ["ok"];
    case "resume_segment_clean": robot.state = 18; return ["ok"];
    case "app_segment_clean": robot.state = 18; robot.inCleaning = 3; return ["ok"];
    default: return ["ok"];
  }
}) as unknown as typeof roborockRpc;
const login: RoborockLogin = {
  v: 1, baseUrl: "http://127.0.0.1:1", clientId: "test", token: "t", rriot: { u: "u", s: "s", h: "h", k: "k", r: { r: "US", a: "http://127.0.0.1:1", m: "tcp://127.0.0.1:1", l: "" } } as RoborockLogin["rriot"],
  homeId: 1, vacuums: [{ duid: "duid-rosie", name: "Rosie", localKey: "local-key-secret", pv: "1.0", model: "roborock.vacuum.a51" }],
  rooms: [{ id: "11", name: "Kitchen" }, { id: "12", name: "Hallway" }], roomsReadAt: clock,
};
let stored: StoredRoborockLogin | null = null;
const store: RoborockLoginStore = {
  async load() { return stored; },
  async update() {},
  async markNeedsReconnect() { if (stored) stored = { ...stored, needsReconnect: true }; },
};
const activity: Array<Record<string, unknown>> = [];
/** Until when the wall screen's asks keep Roborock's connection open (the real keepRoborockSessionOpen's rule). */
let keepOpenTill = 0;
const deps: VacuumDeps = {
  store, rpc: fakeRpc, refreshHome: (async (_h: number, l: RoborockLogin) => l) as typeof refreshRoborockHome, now: () => clock,
  onProblem: () => {}, record: async item => { activity.push(item as unknown as Record<string, unknown>); },
  keepSessionOpen: (_h, forMs, now) => { keepOpenTill = Math.max(keepOpenTill, now + forMs); },
};
const methods = () => calls.map(call => call.method);
const statusReads = () => calls.filter(call => call.method === "get_status").length;
const ROSIE = vacuumKey(HOUSEHOLD, "duid-rosie");
const ALLOW = () => true;

// Not connected (or needing a parent): empty, and nothing is asked (nor kept open).
assert.deepEqual(await readVacuumsForWall(HOUSEHOLD, deps), { vacuums: [] });
assert.equal(keepOpenTill, 0, "nothing kept open when it isn't connected");
stored = { login, needsReconnect: true, version: new Date(1) };
assert.deepEqual(await readVacuumsForWall(HOUSEHOLD, deps), { vacuums: [] });
assert.deepEqual(calls, [], "nothing reaches Roborock when it isn't connected");
stored = { login, needsReconnect: false, version: new Date(1) };
assert.equal(keepOpenTill, 0, "nor when it needs a parent");

// Idle: the status only, at most every 5 minutes, however often the screen asks.
assert.deepEqual(await readVacuumsForWall(HOUSEHOLD, deps), { vacuums: [] }, "docked: nothing to show");
assert.deepEqual(methods(), ["get_status"], "status only: no room list or clean summary for the wall");
for (let minute = 1; minute < 5; minute++) {
  clock += 60_000;
  await readVacuumsForWall(HOUSEHOLD, deps);
}
assert.equal(statusReads(), 1, "a screen asking every minute reads the vacuum at most every 5 minutes");
clock += 60_000 + 1;
await readVacuumsForWall(HOUSEHOLD, deps);
assert.equal(statusReads(), 2);
// Home's card after a status-only read: it still gets its rooms and last-cleaned.
const card = await readVacuums(HOUSEHOLD, deps);
assert.deepEqual(card.vacuums[0].rooms, ["Kitchen", "Hallway"]);
assert.deepEqual(methods().slice(-3), ["get_status", "get_room_mapping", "get_clean_summary"]);
// …and the wall shares that reading.
const afterCard = calls.length;
clock += 60_000;
await readVacuumsForWall(HOUSEHOLD, deps);
assert.equal(calls.length, afterCard, "the wall uses the card's reading");

// A clean starting on its own (a Roborock schedule) shows within about 5 minutes.
robot.state = 5; robot.inCleaning = 1; robot.battery = 92;
let seenAt: number | null = null;
const startedAt = clock;
for (let minute = 0; minute <= 6 && seenAt === null; minute++) {
  clock += 60_000;
  if ((await readVacuumsForWall(HOUSEHOLD, deps)).vacuums.length) seenAt = clock;
}
assert.ok(seenAt !== null && seenAt - startedAt <= WALL_IDLE_READ_MS + 60_000, "noticed within about 5 minutes");
const going = await readVacuumsForWall(HOUSEHOLD, deps);
assert.deepEqual(going, { vacuums: [{ key: ROSIE, name: null, phase: "cleaning", battery: 92, rooms: [], help: null, can: ["pause", "home"] }] }, "one vacuum: \"The vacuum\", no name needed");
assert.deepEqual(Object.keys(going.vacuums[0]).sort(), ["battery", "can", "help", "key", "name", "phase", "rooms"], "exactly the pop-up's fields");
const wire = JSON.stringify(going);
for (const secret of ["duid-rosie", "local-key-secret", "roborock.vacuum", "Kitchen", "Hallway", "lastCleaned", "readAt", "model", "segment", "rriot"]) {
  assert.ok(!wire.includes(secret), `the answer never carries ${secret}`);
}
// While it's going: every 45 seconds at most.
let before = statusReads();
for (let i = 0; i < 20; i++) {
  clock += 30_000;
  await readVacuumsForWall(HOUSEHOLD, deps);
}
const reads = statusReads() - before;
assert.ok(reads >= 9 && reads <= 14, `while cleaning, about every 45 s (asked every 30 s for 10 minutes: ${reads})`);

// Pause from the screen: sent, an adults-only Activity item from "Wall screen", and read again in a few seconds.
assert.equal(takeWallVacuumCommand(HOUSEHOLD, clock), true);
let result = await runWallVacuumCommand(HOUSEHOLD, ROSIE, "pause", WALL_SCREEN, ALLOW, deps);
assert.deepEqual(result, { ok: true, action: "pause", name: "Rosie", rooms: [], onlyOne: true });
assert.equal(methods().at(-1), "app_pause");
assert.deepEqual(activity.at(-1), { householdId: HOUSEHOLD, kind: "vacuum.paused", actor: WALL_SCREEN, target: null, detail: null, groupKey: `pause:${ROSIE}` });
before = statusReads();
clock += 3_000;
await readVacuumsForWall(HOUSEHOLD, deps);
assert.equal(statusReads(), before, "not at once: the vacuum needs a moment to change");
clock += 6_000;
const paused = await readVacuumsForWall(HOUSEHOLD, deps);
assert.equal(statusReads(), before + 1, "read again about 8 s after the command");
assert.deepEqual(paused.vacuums[0].can, ["resume", "home"]);
assert.equal(paused.vacuums[0].phase, "paused");
// Pause again now is not what it can do: nothing is sent.
const sent = calls.length;
assert.deepEqual(await runWallVacuumCommand(HOUSEHOLD, ROSIE, "pause", WALL_SCREEN, ALLOW, deps), { ok: false, problem: "not_now" });
assert.deepEqual(await runWallVacuumCommand(HOUSEHOLD, "not-a-vacuum-key-00000", "home", WALL_SCREEN, ALLOW, deps), { ok: false, problem: "not_now" }, "a key that isn't one of its vacuums");
assert.equal(calls.length, sent, "nothing sent for either");
// A tap that can't be done never spends voice's allowance; a used-up allowance sends nothing.
let spent = 0;
const counting = () => { spent++; return true; };
await runWallVacuumCommand(HOUSEHOLD, ROSIE, "pause", WALL_SCREEN, counting, deps);
await runWallVacuumCommand(HOUSEHOLD, "made-up-key-0000000000", "home", WALL_SCREEN, counting, deps);
assert.equal(spent, 0, "stale or made-up taps cost nothing");
assert.deepEqual(await runWallVacuumCommand(HOUSEHOLD, ROSIE, "home", WALL_SCREEN, () => false, deps), { ok: false, problem: "wall_limited" });
assert.equal(calls.length, sent, "nothing sent when the allowance is used up");

// Resume reads the vacuum afresh and carries the paused clean on: a whole-house clean is app_start (it resumes).
result = await runWallVacuumCommand(HOUSEHOLD, ROSIE, "resume", WALL_SCREEN, ALLOW, deps);
assert.equal(result.ok, true);
assert.deepEqual(methods().slice(-2), ["get_status", "app_start"]);
assert.equal(activity.at(-1)!.kind, "vacuum.resumed");
// A room clean carries on with resume_segment_clean, its rooms named in Activity.
await runVacuumCommand(HOUSEHOLD, { key: ROSIE }, "rooms", ["kitchen"], { memberId: 1, label: null }, deps);
robot.state = 10;
clock += 9_000;
assert.equal((await readVacuumsForWall(HOUSEHOLD, deps)).vacuums[0].phase, "paused");
result = await runWallVacuumCommand(HOUSEHOLD, ROSIE, "resume", WALL_SCREEN, ALLOW, deps);
assert.deepEqual(methods().slice(-2), ["get_status", "resume_segment_clean"]);
assert.equal(activity.at(-1)!.target, "the Kitchen");
clock += 9_000;
const rooms = await readVacuumsForWall(HOUSEHOLD, deps);
assert.deepEqual(rooms.vacuums[0].rooms, ["Kitchen"], "cleaning the rooms HomeHub asked for");
// The reading says paused, but the vacuum went home meanwhile: Resume never turns into a new clean.
robot.state = 10;
clock += WALL_ACTIVE_READ_MS + 1;
await readVacuumsForWall(HOUSEHOLD, deps);
robot.state = 8; robot.inCleaning = 0;
const beforeStale = calls.length;
assert.deepEqual(await runWallVacuumCommand(HOUSEHOLD, ROSIE, "resume", WALL_SCREEN, ALLOW, deps), { ok: false, problem: "not_paused" });
assert.deepEqual(methods().slice(beforeStale), ["get_status"], "read afresh, then nothing sent");
assert.ok(!methods().slice(beforeStale).includes("app_start"));

// Send home and Resume at the same moment (two screens, or voice and a tap): one after the other, so the Resume
// reads the vacuum going home and sends nothing, never a fresh whole-house clean (security review).
robot.state = 10; robot.inCleaning = 1; robot.error = 0;
clock += WALL_ACTIVE_READ_MS + 1;
await readVacuumsForWall(HOUSEHOLD, deps);
const raceFrom = calls.length;
const [homeFirst, resumeAfter] = await Promise.all([
  runVacuumCommand(HOUSEHOLD, { key: ROSIE }, "home", [], WALL_SCREEN, deps),
  runWallVacuumCommand(HOUSEHOLD, ROSIE, "resume", WALL_SCREEN, ALLOW, deps),
]);
assert.equal(homeFirst.ok, true);
assert.deepEqual(resumeAfter, { ok: false, problem: "not_paused" });
assert.ok(!methods().slice(raceFrom).includes("app_start"), "no clean started");

// Stuck away from the dock: Send home, its words, never its code.
robot.state = 12; robot.error = 8; robot.inCleaning = 1;
clock += WALL_ACTIVE_READ_MS + 1;
const stuck = await readVacuumsForWall(HOUSEHOLD, deps);
assert.deepEqual(stuck.vacuums[0], { key: ROSIE, name: null, phase: "stuck", battery: 92, rooms: [], help: "it's trapped", can: ["home"] });
result = await runWallVacuumCommand(HOUSEHOLD, ROSIE, "home", WALL_SCREEN, ALLOW, deps);
assert.equal(methods().at(-1), "app_charge");
assert.equal(activity.at(-1)!.kind, "vacuum.sent_home");
robot.error = 0;
clock += 9_000;
assert.equal((await readVacuumsForWall(HOUSEHOLD, deps)).vacuums[0].phase, "returning", "on its way back");
robot.state = 8;
clock += WALL_ACTIVE_READ_MS + 1;
assert.deepEqual(await readVacuumsForWall(HOUSEHOLD, deps), { vacuums: [] }, "docked: the pop-up and pill go");

// Started by voice (or the app) but slow to leave the dock: read at the 45-second pace for 2 minutes after the
// command, so the pop-up comes within about a minute rather than 5.
resetVacuums();
robot.state = 8; robot.inCleaning = 0;
clock += WALL_IDLE_READ_MS + 1;
await readVacuumsForWall(HOUSEHOLD, deps);
await runVacuumCommand(HOUSEHOLD, { key: ROSIE }, "start", [], { memberId: null, label: "Wall screen" }, deps);
robot.state = 8; robot.inCleaning = 0; // still on the dock a few seconds later
before = statusReads();
clock += 9_000;
assert.deepEqual(await readVacuumsForWall(HOUSEHOLD, deps), { vacuums: [] }, "not off the dock yet");
assert.equal(statusReads(), before + 1, "read again after the command");
robot.state = 5; robot.inCleaning = 1;
clock += WALL_ACTIVE_READ_MS + 1;
assert.equal((await readVacuumsForWall(HOUSEHOLD, deps)).vacuums[0]?.phase, "cleaning", "seen within a minute of the start");
robot.state = 8; robot.inCleaning = 0;
clock += WALL_AFTER_COMMAND_MS;
await readVacuumsForWall(HOUSEHOLD, deps);
before = statusReads();
clock += WALL_ACTIVE_READ_MS + 1;
await readVacuumsForWall(HOUSEHOLD, deps);
assert.equal(statusReads(), before, "back to every 5 minutes two minutes after the command, with nothing going");

// The wall's allowance is voice's: 4 a minute, whoever spends it.
resetVacuums();
const t = clock;
assert.equal(takeWallVacuumCommand(HOUSEHOLD, t), true, "voice");
assert.equal(takeWallVacuumCommand(HOUSEHOLD, t + 1), true, "voice");
assert.equal(takeWallVacuumCommand(HOUSEHOLD, t + 2), true, "a button");
assert.equal(takeWallVacuumCommand(HOUSEHOLD, t + 3), true, "a button");
assert.equal(takeWallVacuumCommand(HOUSEHOLD, t + 4), false, "the 5th in a minute, from either");

// Left paused (or stuck) for hours: 45-second reads for 3 hours, then every 5 minutes.
resetVacuums();
robot.state = 10; robot.inCleaning = 1; robot.error = 0;
calls.length = 0;
const pausedFrom = clock;
while (clock - pausedFrom < WALL_ACTIVE_FOR_MS + 60 * 60_000) {
  clock += 30_000;
  await readVacuumsForWall(HOUSEHOLD, deps);
}
const firstThree = Math.ceil(WALL_ACTIVE_FOR_MS / WALL_ACTIVE_READ_MS);
assert.ok(statusReads() <= firstThree + 13, `fast for 3 hours, then 5 minutes (${statusReads()} reads in 4 hours)`);
assert.ok(statusReads() >= Math.floor(WALL_ACTIVE_FOR_MS / 60_000) + 10, "but fast during those 3 hours");

// Roborock not answering: the last reading is kept a while, but the wall never shows one older than 10 minutes.
resetVacuums();
robot.state = 5; robot.inCleaning = 1;
clock += 60_000;
assert.equal((await readVacuumsForWall(HOUSEHOLD, deps)).vacuums.length, 1);
failWith = new RoborockError("unavailable");
calls.length = 0;
let shownUntil = clock;
const failingFrom = clock;
while (clock - failingFrom < 30 * 60_000) {
  clock += 30_000;
  if ((await readVacuumsForWall(HOUSEHOLD, deps)).vacuums.length) shownUntil = clock;
}
assert.ok(shownUntil - failingFrom <= WALL_STALE_MS, "an old \"cleaning\" isn't left on the screen");
const failedReads = statusReads();
assert.ok(failedReads <= 1 + 30 / 5 + 1, `while Roborock fails, every 5 minutes at most (${failedReads} reads in 30 minutes)`);
// A refused login: needs a parent, and nothing more is sent.
failWith = new RoborockError("refused");
clock += WALL_IDLE_READ_MS + 1;
assert.deepEqual(await readVacuumsForWall(HOUSEHOLD, deps), { vacuums: [] });
assert.equal(stored!.needsReconnect, true);
const afterRefused = calls.length;
for (let i = 0; i < 5; i++) {
  clock += 10 * 60_000;
  await readVacuumsForWall(HOUSEHOLD, deps);
}
assert.equal(calls.length, afterRefused, "nothing reaches Roborock until a parent reconnects");
assert.ok(failedReads > 0);
failWith = null;

// Two vacuums: each by its own (cleaned) name.
resetVacuums();
stored = { login: { ...login, vacuums: [...login.vacuums, { duid: "duid-two", name: "Upstairs\u200b bot", localKey: "k2", pv: "B01", model: null }, { duid: "duid-three", name: "Bot", localKey: "k3", pv: "1.0", model: null }] }, needsReconnect: false, version: new Date(2) };
const twoRpc = (async (h: number, l: RoborockLogin, duid: string, method: string, params?: unknown[]) => duid === "duid-three" ? [{ state: 8, battery: 100, error_code: 0, in_cleaning: 0 }] : (fakeRpc as unknown as (...args: unknown[]) => Promise<unknown>)(h, l, duid, method, params)) as unknown as typeof roborockRpc;
const two = await readVacuumsForWall(HOUSEHOLD, { ...deps, rpc: twoRpc });
assert.deepEqual(two.vacuums.map(item => item.name), ["Rosie"], "with two it can talk to, the name; the docked one and the unsupported one aren't shown");

// The connection's rule: 2 minutes after its last use, 6 while the wall screen is asking (longer than its 5-minute read).
assert.ok(SESSION_WALL_IDLE_MS > WALL_IDLE_READ_MS && SESSION_IDLE_MS < WALL_IDLE_READ_MS);
assert.equal(sessionStaysOpen(0, WALL_IDLE_READ_MS, 0), false, "nobody asking: closed before the next read, as before");
assert.equal(sessionStaysOpen(0, WALL_IDLE_READ_MS, WALL_IDLE_READ_MS + 1), true, "the wall asking: open for the next read");
assert.equal(sessionStaysOpen(0, SESSION_WALL_IDLE_MS, Infinity), false, "never past 6 minutes unused");
{
  const client = code(read("lib/roborockClient.ts"));
  const keep = client.slice(client.indexOf("export function keepRoborockSessionOpen"), client.indexOf("export function sessionStaysOpen"));
  assert.doesNotMatch(keep, /openSession|sessionFor|publish|connect\(/, "keeping open never opens or sends anything");
  assert.match(client, /function closeWhenIdle[\s\S]*sessionStaysOpen\(session\.lastUsed/, "the session timer uses that rule");
  assert.match(client, /forgetRoborockSession[\s\S]*keepOpenUntil\.delete\(householdId\)/, "a disconnect forgets it");
}

// The read counts written in the PR, from the rules above (one vacuum, the screen asking once a minute by day and
// every 30 s while it's going, never during the night clock, 10 PM to 6 AM).
{
  resetVacuums();
  stored = { login, needsReconnect: false, version: new Date(3) };
  const dayStart = Date.UTC(2026, 11, 25, 6);
  const run = async (cleanFrom: number | null, cleanMinutes: number) => {
    calls.length = 0;
    resetVacuums();
    for (let at = dayStart; at < dayStart + 16 * 60 * 60_000;) {
      clock = at;
      const cleaning = cleanFrom !== null && at >= cleanFrom && at < cleanFrom + cleanMinutes * 60_000;
      robot.state = cleaning ? 5 : 8; robot.inCleaning = cleaning ? 1 : 0; robot.error = 0;
      const answer = await readVacuumsForWall(HOUSEHOLD, deps);
      at += answer.vacuums.length ? 30_000 : 60_000;
    }
    return statusReads();
  };
  // Connections to Roborock's broker on such a day: a read opens one only if the last closed meanwhile. The wall's
  // asks are replayed against the session rule, checked every 15 s (the real timer checks at most a minute apart).
  const connections = async (cleanFrom: number | null, cleanMinutes: number, keep: boolean) => {
    const asks: number[] = [];
    const saved = deps.keepSessionOpen;
    deps.keepSessionOpen = (_h, forMs, now) => { if (keep) asks.push(now + forMs); };
    await run(cleanFrom, cleanMinutes);
    deps.keepSessionOpen = saved;
    const uses = calls.map(call => call.at ?? 0);
    let till = 0, opened = 0, last = -Infinity, ask = 0;
    for (const at of uses) {
      let open = last > -Infinity;
      for (let t = last + 15_000; open && t < at; t += 15_000) {
        while (ask < asks.length && asks[ask] - WALL_KEEPS_SESSION_MS <= t) till = Math.max(till, asks[ask++]);
        if (!sessionStaysOpen(last, t, till)) open = false;
      }
      if (!open) opened++;
      last = at;
    }
    return opened;
  };
  const before = await connections(null, 0, false);
  const idleConnections = await connections(null, 0, true);
  const cleanConnections = await connections(dayStart + 3 * 60 * 60_000, 60, true);
  assert.ok(before > 150, `before: a connection per idle read (${before})`);
  assert.equal(idleConnections, 1, "an idle day: one connection");
  assert.equal(cleanConnections, 1, "a day with a one-hour clean: one connection");
  console.log(`connections a day: ${before} before, now idle day ${idleConnections}, a day with a one-hour clean ${cleanConnections}`);
  const idle = await run(null, 0);
  const withClean = await run(dayStart + 3 * 60 * 60_000, 60);
  assert.ok(idle <= 16 * 12 + 1, `an idle day: ${idle} reads`);
  assert.ok(withClean <= idle + 60 * 60_000 / WALL_ACTIVE_READ_MS + 6, `a day with a one-hour clean: ${withClean} reads`);
  console.log(`read counts: idle day ${idle}, a day with a one-hour clean ${withClean} (status reads, one vacuum)`);
}

// ── end to end over the fake Roborock's broker: the same methods, nothing new ──
{
  resetVacuums();
  const fake = await startFakeRoborock();
  process.env.ROBOROCK_IOT_URL = fake.url;
  setRoborockRpcTimeout(1_500);
  const realLogin: RoborockLogin = {
    v: 1, baseUrl: fake.url, clientId: "test", token: FAKE_TOKEN, rriot: { ...FAKE_RRIOT, r: { r: "US", a: fake.url, m: fake.mqttUrl, l: "" } }, homeId: FAKE_HOME_ID,
    vacuums: [{ duid: FAKE_DEVICE.duid, name: FAKE_DEVICE.name, localKey: FAKE_DEVICE.localKey, pv: "1.0", model: "roborock.vacuum.a51" }],
    rooms: [{ id: "11", name: "Kitchen" }], roomsReadAt: Date.now(),
  };
  const realStore: RoborockLoginStore = { async load() { return { login: realLogin, needsReconnect: false, version: new Date(5) }; }, async update() {}, async markNeedsReconnect() {} };
  const real: VacuumDeps = { store: realStore, rpc: roborockRpc, refreshHome: refreshRoborockHome, now: () => Date.now(), onProblem: () => {}, record: async () => {} };
  try {
    fake.state.robot = { state: 5, battery: 70, error: 0, inCleaning: 1 };
    const answer = await readVacuumsForWall(7_777, real);
    assert.equal(answer.vacuums[0]?.phase, "cleaning");
    assert.ok(!JSON.stringify(answer).includes(FAKE_DEVICE.duid) && !JSON.stringify(answer).includes(FAKE_DEVICE.sn));
    const key = answer.vacuums[0].key;
    assert.equal((await runWallVacuumCommand(7_777, key, "pause", WALL_SCREEN, ALLOW, real)).ok, true);
    resetVacuums();
    assert.equal((await runWallVacuumCommand(7_777, key, "resume", WALL_SCREEN, ALLOW, real)).ok, true);
    resetVacuums();
    assert.equal((await runWallVacuumCommand(7_777, key, "home", WALL_SCREEN, ALLOW, real)).ok, true);
    assert.deepEqual(fake.state.commands.map((item: { method: string }) => item.method), ["get_status", "app_pause", "get_status", "get_status", "app_start", "get_status", "app_charge"]);
    for (const item of fake.state.commands as Array<{ method: string }>) assert.ok((VACUUM_COMMANDS as readonly string[]).includes(item.method));
    assert.equal(fake.state.robot.state, 6, "on its way home");
  } finally {
    forgetRoborockSession(7_777);
    resetVacuums();
    await fake.close();
  }
}

console.log("kiosk vacuum tests passed");
