// The wall screen app's Sonos relay hub (lib/sonosRelay.ts): what it accepts and how commands flow.
import assert from "node:assert/strict";
import { RELAY_TIMING, cleanRelayRooms, forgetRelay, relayPoll, relayRepaired, relayRooms, resetRelays, sendToRelay, validRelayCommand } from "../src/lib/sonosRelay";
import { normalizePairCode, newPairCode, newRelayToken } from "../src/lib/sonosRelayCodes";

const SPORT = "RINCON_SPORT01400";
const rooms = [{ uuid: SPORT, name: "Sport Court" }];

// Rooms the relay reports are cleaned; anything odd is refused outright.
assert.deepEqual(cleanRelayRooms([{ uuid: SPORT, name: " Sport\u0007 Court " }, { uuid: SPORT, name: "dup" }]), [{ uuid: SPORT, name: "Sport Court" }]);
// An odd entry is dropped (one stray device mustn't take the relay offline); too many are capped.
assert.deepEqual(cleanRelayRooms([{ uuid: "http://evil/", name: "x" }, { uuid: SPORT, name: "Sport Court" }]), [{ uuid: SPORT, name: "Sport Court" }]);
assert.equal(cleanRelayRooms("nope"), null);
// Names reach the wall screen and voice while Sonos is busy: no markup, odd breaks, links or addresses.
assert.deepEqual(cleanRelayRooms([
  { uuid: SPORT, name: "Sport<b>Court</b>\u2028\u0085 Two" },
  { uuid: "RINCON_LINK000001400", name: "visit www.example.com" },
  { uuid: "RINCON_MAIL000001400", name: "mail me@example.org" },
  { uuid: "RINCON_HTTP000001400", name: "https://x.test" },
]), [{ uuid: SPORT, name: "Sport b Court /b Two" }]);
assert.equal(cleanRelayRooms(Array.from({ length: 40 }, (_, i) => ({ uuid: `RINCON_ROOM${String(i).padStart(6, "0")}`, name: "r" })))?.length, 32);

// Only allow-listed commands, for rooms the relay found, with plain Spotify links.
assert.ok(validRelayCommand({ kind: "play", rooms: [SPORT], links: ["spotify:playlist:37i9dQZF1DXcBWIGoYBM5M"] }, rooms));
assert.ok(!validRelayCommand({ kind: "play", rooms: ["RINCON_OTHER01400"], links: ["spotify:track:4uLU6hMCjMI75M1A2tKUQC"] }, rooms));
assert.ok(!validRelayCommand({ kind: "play", rooms: [SPORT], links: ["http://192.168.1.1:1400/evil"] }, rooms));
assert.ok(!validRelayCommand({ kind: "play", rooms: [SPORT], links: ["spotify:artist:0OdUWJ0sBjDrqHygGUXeCF"] }, rooms));
assert.ok(!validRelayCommand({ kind: "volume", rooms: [SPORT], percent: 101 }, rooms));
assert.ok(!validRelayCommand({ kind: "reboot", room: SPORT } as never, rooms));

// Pairing codes and tokens.
const code = newPairCode();
assert.match(code, /^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$/);
assert.equal(normalizePairCode(` ${code.toLowerCase()} `), code.replace("-", ""));
assert.equal(normalizePairCode("O0O0-1I1I"), null);
assert.match(newRelayToken(), /^hhr_[A-Za-z0-9_-]{43}$/);

// No relay: offline, and no rooms.
resetRelays();
assert.deepEqual(relayRooms(1), []);
assert.deepEqual(await sendToRelay(1, { kind: "pause", room: SPORT }), { ok: false, problem: "relay_offline" });

// A waiting poll gets the command at once; the next poll carries the result back.
const poll = relayPoll(1, 7, rooms, []);
assert.deepEqual(relayRooms(1), rooms);
const sent = sendToRelay(1, { kind: "play", rooms: [SPORT], links: ["spotify:track:4uLU6hMCjMI75M1A2tKUQC"] });
const delivered = await poll;
assert.equal(delivered.length, 1);
assert.equal(delivered[0].command.kind, "play");
const next = relayPoll(1, 7, rooms, [{ id: delivered[0].id, ok: true }], { waitMs: 20 });
assert.deepEqual(await sent, { ok: true });
assert.deepEqual(await next, []);

// A failure comes back with a known problem only; anything else is "failed". Results for unknown ids are ignored.
const sent2 = sendToRelay(1, { kind: "next", room: SPORT });
const queued = await relayPoll(1, 7, rooms, [{ id: "made-up", ok: true }], { waitMs: 20 });
assert.equal(queued.length, 1, "queued while no poll was waiting, delivered on the next one");
await relayPoll(1, 7, rooms, [{ id: queued[0].id, ok: false, problem: "spotify_not_added" }], { waitMs: 5 });
assert.deepEqual(await sent2, { ok: false, problem: "spotify_not_added" });
const sent3 = sendToRelay(1, { kind: "next", room: SPORT });
const queued3 = await relayPoll(1, 7, rooms, [], { waitMs: 5 });
await relayPoll(1, 7, rooms, [{ id: queued3[0].id, ok: false, problem: "<script>" }], { waitMs: 5 });
assert.deepEqual(await sent3, { ok: false, problem: "failed" });

// No answer in time: a timeout, and the command isn't delivered late.
const slow = await sendToRelay(1, { kind: "pause", room: SPORT }, 10);
assert.deepEqual(slow, { ok: false, problem: "relay_timeout" });
assert.deepEqual(await relayPoll(1, 7, rooms, [], { waitMs: 5 }), []);

// Not polled for a while: offline.
RELAY_TIMING.connectedMs = 1;
await new Promise(resolve => setTimeout(resolve, 5));
assert.deepEqual(relayRooms(1), []);
RELAY_TIMING.connectedMs = 45_000;

// A command that can't be sent (a room the relay didn't find) says so before anything reaches it.
const notSentPoll = relayPoll(1, 7, rooms, [], { waitMs: 20 });
assert.deepEqual(await sendToRelay(1, { kind: "pause", room: "RINCON_OTHER01400" }), { ok: false, problem: "relay_not_sent" });
assert.deepEqual(await notSentPoll, []);

// Revoked: whatever waited is answered, it's gone, and a poll that was already past its token check isn't let back in.
const waiting = relayPoll(1, 7, rooms, [], { waitMs: 5_000 });
forgetRelay(1, 7);
assert.deepEqual(await waiting, []);
assert.deepEqual(relayRooms(1), []);
assert.deepEqual(await relayPoll(1, 7, rooms, [], { waitMs: 5_000 }), []);
assert.deepEqual(relayRooms(1), [], "still gone");
// Paired again with a new code: welcome back, and the old token's waiting poll was answered.
relayRepaired(1, 7);
const back = relayPoll(1, 7, rooms, [], { waitMs: 20 });
assert.deepEqual(relayRooms(1), rooms);
const old = relayPoll(1, 7, rooms, [], { waitMs: 5_000 });
relayRepaired(1, 7);
assert.deepEqual(await old, []);
await back;

// An aborted poll (the app went away) ends at once.
const abort = new AbortController();
const aborted = relayPoll(2, 8, rooms, [], { waitMs: 5_000, abort: abort.signal });
abort.abort();
assert.deepEqual(await aborted, []);
resetRelays();
console.log("sonos-relay tests passed");
