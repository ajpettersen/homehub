// A Sonos account with more than one system: when the stored one shows no rooms, HomeHub moves to the one
// that has rooms (lib/sonosHouseholdPick.ts), and the Settings check says so instead of an empty list.
import assert from "node:assert/strict";
import { forgetSonosCache, getSonosState } from "../src/lib/kioskSonos";
import { GONE_CONFIRM_MS, REPICK_EVERY_MS, forgetHouseholdPick, pickHouseholdWithRooms } from "../src/lib/sonosHouseholdPick";
import { sonosSession, type SonosTokenStore } from "../src/lib/sonosClient";
import { FAKE_CLIENT_ID, FAKE_CLIENT_SECRET, FAKE_HOUSEHOLD, createFakeSonosState, startFakeSonos } from "./fake-sonos.mjs";

const SPORT = "RINCON_SPORT01400";
const SPORT2 = "RINCON_SPORT201400";
const EMPTY = "Sonos_oldHouse.1";
const fakeState = createFakeSonosState([[SPORT, "Sport Court"], [SPORT2, "Sport Court 2"]]) as ReturnType<typeof createFakeSonosState> & { emptyHouseholds?: string[] };
fakeState.emptyHouseholds = [EMPTY];
const fake = await startFakeSonos({ state: fakeState });
process.env.SONOS_LOGIN_URL = fake.loginUrl;
process.env.SONOS_API_URL = fake.apiUrl;
const config = { clientId: FAKE_CLIENT_ID, clientSecret: FAKE_CLIENT_SECRET, redirectUri: "https://home.test/api/sonos/callback" };

// Connected to the empty system (what "uses its first" did when the account lists an old one first).
let row = { refreshToken: "rt-1", sonosHouseholdId: EMPTY, needsReconnect: false };
const saved: string[] = [];
const store: SonosTokenStore = {
  async load() { return { ...row }; },
  async saveRefreshToken(_h, token) { row = { ...row, refreshToken: token }; },
  async markNeedsReconnect() {},
  async saveSonosHouseholdId(_h, id, replacing) { assert.equal(replacing, row.sonosHouseholdId); saved.push(id); row = { ...row, sonosHouseholdId: id }; },
};

try {
  // Listed but empty for a moment (power cut at home), nothing tying the other system to home: stay put.
  const quiet = await getSonosState(31, config, store);
  assert.deepEqual(quiet.rooms, [], "no switch to another system on a hunch");
  assert.deepEqual(saved, []);

  // The stored system is gone from the account (every read fails): after two looks 3+ minutes apart both
  // say so, the one with rooms is used and kept. One look alone never switches.
  forgetSonosCache(31);
  row = { ...row, sonosHouseholdId: "Sonos_gone.9" };
  const once = await getSonosState(31, config, store);
  assert.notEqual(once.error, null, "first look: not yet");
  assert.deepEqual(saved, [], "one odd answer never moves the screen");
  const realNow = Date.now;
  Date.now = () => realNow() + GONE_CONFIRM_MS + 1_000;
  let state;
  try {
    const { forgetSonosStateCache } = await import("../src/lib/kioskSonos");
    forgetSonosStateCache(31);
    state = await getSonosState(31, config, store);
  } finally {
    Date.now = realNow;
  }
  assert.equal(state.error, null);
  assert.deepEqual(state.rooms.map(room => room.name).sort(), ["Sport Court", "Sport Court 2"], "the system with rooms is used");
  assert.deepEqual(saved, [FAKE_HOUSEHOLD], "and kept from then on");

  // Already on the system with rooms: nothing looks again.
  forgetSonosCache(31);
  await getSonosState(31, config, store);
  assert.deepEqual(saved, [FAKE_HOUSEHOLD]);

  // The relay found these speakers at home: switch even though the stored system is still listed.
  const session = sonosSession(32, config, store);
  assert.equal((await pickHouseholdWithRooms(32, session, EMPTY, [SPORT], 0))?.sonosHouseholdId, FAKE_HOUSEHOLD, "relay match");
  // Nothing better: null, and no look again for 10 minutes, even once a better one exists.
  fakeState.emptyHouseholds = [EMPTY, "Sonos_other.2"];
  assert.equal(await pickHouseholdWithRooms(33, session, FAKE_HOUSEHOLD, [], 1_000_000), null, "the others are empty");
  assert.equal(await pickHouseholdWithRooms(33, session, "Sonos_gone.9", [], 1_000_000 + REPICK_EVERY_MS - 1), null, "throttled");
  const t = 1_000_000 + REPICK_EVERY_MS;
  assert.equal(await pickHouseholdWithRooms(33, session, "Sonos_gone.9", [], t), null, "looks again after 10 minutes: gone once, not yet");
  assert.equal(await pickHouseholdWithRooms(33, session, "Sonos_gone.9", [], t + GONE_CONFIRM_MS - 1), null, "the confirming look waits 3 minutes");
  assert.equal((await pickHouseholdWithRooms(33, session, "Sonos_gone.9", [], t + GONE_CONFIRM_MS))?.sonosHouseholdId, FAKE_HOUSEHOLD, "gone twice: switch");
  forgetHouseholdPick(33);

  // A hiccup: missing on one look, listed again on the next: forgotten, and a later miss starts over.
  const gone = "Sonos_flaky.1";
  fakeState.emptyHouseholds = [EMPTY];
  assert.equal(await pickHouseholdWithRooms(37, session, gone, [], 0), null, "missing once");
  fakeState.emptyHouseholds = [EMPTY, gone];
  assert.equal(await pickHouseholdWithRooms(37, session, gone, [], GONE_CONFIRM_MS), null, "back on the list");
  fakeState.emptyHouseholds = [EMPTY];
  assert.equal(await pickHouseholdWithRooms(37, session, gone, [], GONE_CONFIRM_MS + REPICK_EVERY_MS), null, "missing again counts as a first time");
  assert.equal((await pickHouseholdWithRooms(37, session, gone, [], GONE_CONFIRM_MS * 2 + REPICK_EVERY_MS))?.sonosHouseholdId, FAKE_HOUSEHOLD);
  forgetHouseholdPick(37);
  // Two odd answers far apart (days, with the system fine in between): the old mark doesn't count.
  assert.equal(await pickHouseholdWithRooms(38, session, gone, [], 0), null, "missing once");
  assert.equal(await pickHouseholdWithRooms(38, session, gone, [], 60 * 60_000), null, "an hour later is a new first time");
  assert.equal((await pickHouseholdWithRooms(38, session, gone, [], 60 * 60_000 + GONE_CONFIRM_MS))?.sonosHouseholdId, FAKE_HOUSEHOLD, "confirmed 3 minutes after that");
  forgetHouseholdPick(33);

  // Two systems with rooms: the one whose speakers the relay found wins over a bigger one; else the bigger one.
  const groups = (ids: string[]) => ({
    groups: ids.map(id => ({ id: `${id}:1`, name: id, coordinatorId: id, playerIds: [id], playbackState: "PLAYBACK_STATE_IDLE" })),
    players: ids.map(id => ({ id, name: id.slice(7, 12) })),
  });
  const stub = {
    async sonosHouseholdId() { return "Sonos_a.1"; },
    async request(_m: string, path: string) {
      if (path === "/households") return { households: [{ id: "Sonos_a.1" }, { id: "Sonos_big.1" }, { id: "Sonos_court.1" }] };
      if (path.includes("Sonos_big.1")) return groups(["RINCON_KITCH01400", "RINCON_LIVIN01400", "RINCON_DENNN01400"]);
      if (path.includes("Sonos_court.1")) return groups([SPORT]);
      return groups([]);
    },
  };
  assert.equal((await pickHouseholdWithRooms(34, stub, "Sonos_a.1", [SPORT], 0))?.sonosHouseholdId, "Sonos_court.1", "the relay's system");
  assert.equal(await pickHouseholdWithRooms(35, stub, "Sonos_a.1", [], 0), null, "a bigger system alone isn't clear enough (it may be the cabin)");
  assert.equal(await pickHouseholdWithRooms(36, stub, "Sonos_gone.1", [], 0), null, "stored one gone once: wait");
  assert.equal((await pickHouseholdWithRooms(36, stub, "Sonos_gone.1", [], GONE_CONFIRM_MS))?.sonosHouseholdId, "Sonos_big.1", "gone twice: the most rooms");

  console.log("sonos-household-pick: ok");
} finally {
  await fake.close();
}
