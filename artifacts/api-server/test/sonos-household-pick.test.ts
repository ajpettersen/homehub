// A Sonos account with more than one system: when the stored one shows no rooms, HomeHub moves to the one
// that has rooms (lib/sonosHouseholdPick.ts), and the Settings check says so instead of an empty list.
import assert from "node:assert/strict";
import { forgetSonosCache, getSonosState } from "../src/lib/kioskSonos";
import { REPICK_EVERY_MS, forgetHouseholdPick, pickHouseholdWithRooms } from "../src/lib/sonosHouseholdPick";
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
  async saveSonosHouseholdId(_h, id) { saved.push(id); row = { ...row, sonosHouseholdId: id }; },
};

try {
  const state = await getSonosState(31, config, store);
  assert.equal(state.error, null);
  assert.deepEqual(state.rooms.map(room => room.name).sort(), ["Sport Court", "Sport Court 2"], "the system with rooms is used");
  assert.deepEqual(saved, [FAKE_HOUSEHOLD], "and kept from then on");
  assert.equal(row.sonosHouseholdId, FAKE_HOUSEHOLD);

  // Already on the system with rooms: nothing looks again.
  forgetSonosCache(31);
  await getSonosState(31, config, store);
  assert.deepEqual(saved, [FAKE_HOUSEHOLD]);

  // No better system: null. Then nothing looks again for 10 minutes, even once a better one exists.
  const session = sonosSession(32, config, store);
  fakeState.emptyHouseholds = [EMPTY, "Sonos_other.2"];
  assert.equal(await pickHouseholdWithRooms(32, session, FAKE_HOUSEHOLD, [], 1_000_000), null, "the others are empty");
  assert.equal(await pickHouseholdWithRooms(32, session, EMPTY, [], 1_000_000 + REPICK_EVERY_MS - 1), null, "throttled");
  assert.equal((await pickHouseholdWithRooms(32, session, EMPTY, [], 1_000_000 + REPICK_EVERY_MS))?.sonosHouseholdId, FAKE_HOUSEHOLD, "looks again after 10 minutes");
  forgetHouseholdPick(32);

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
  assert.equal((await pickHouseholdWithRooms(33, stub, "Sonos_a.1", [SPORT], 0))?.sonosHouseholdId, "Sonos_court.1", "the relay's system");
  assert.equal((await pickHouseholdWithRooms(34, stub, "Sonos_a.1", [], 0))?.sonosHouseholdId, "Sonos_big.1", "else the most rooms");

  console.log("sonos-household-pick: ok");
} finally {
  await fake.close();
}
