// "Homie can't see the Sport Court speaker": voice's Sonos rooms when Sonos's own
// list isn't there (src/lib/voiceSonosRooms.ts), and the plainer replies.
import assert from "node:assert/strict";
import { placeForVoice } from "../src/lib/voicePlaces";
import { forgetSonosRooms, missingRoomReply, rememberSonosRooms, rememberedSonosRooms, withRelayRooms } from "../src/lib/voiceSonosRooms";

const court = { id: "RINCON_COURT01400", name: "Sport Court", groupId: "RINCON_COURT01400" };
const kitchen = { id: "RINCON_KITCH01400", name: "Kitchen", groupId: "RINCON_KITCH01400" };
const group = (room: typeof court) => ({ id: room.id, name: room.name, coordinatorId: room.id, roomIds: [room.id], playback: "idle" as const, volume: 20, nowPlaying: null, playModes: null });
const phone = { id: "p1", name: "Emily's iPhone", type: "Smartphone" };

// The bug: Sonos's list missing (outage, or the first minute after a deploy), Spotify not listing the room.
let place = placeForVoice("the sport court speaker", "play music in the sport court", [], [phone]);
assert.equal(place.kind, "reply");
assert.match((place as { reply: string }).reply, /can't see the sport court/i, "the old reply, with nothing better to go on");

// The relay sees it on the home network: voice can use it, by Sonos's own player id.
const fromRelay = withRelayRooms({ rooms: [], groups: [] }, [{ uuid: court.id, name: "Sport Court" }]);
assert.deepEqual(fromRelay.rooms, [court]);
assert.equal(fromRelay.groups[0].coordinatorId, court.id);
assert.equal(fromRelay.groups[0].playback, "idle");
place = placeForVoice("the sport court speaker", "play music in the sport court", fromRelay.rooms, [phone]);
assert.equal(place.kind, "rooms");
assert.deepEqual((place as { rooms: Array<{ id: string }> }).rooms.map(room => room.id), [court.id]);

// Rooms Sonos listed aren't added twice (by id or by name); Sonos's own entry wins.
const both = withRelayRooms({ rooms: [court, kitchen], groups: [group(court), group(kitchen)] }, [{ uuid: court.id, name: "Sport Court" }, { uuid: "other", name: "kitchen" }]);
assert.equal(both.rooms.length, 2);
assert.equal(both.groups[0].volume, 20, "Sonos's own group is kept as it was");
const extra = withRelayRooms({ rooms: [kitchen], groups: [group(kitchen)] }, [{ uuid: court.id, name: "Sport Court" }]);
assert.deepEqual(extra.rooms.map(room => room.name), ["Kitchen", "Sport Court"], "a room only the relay sees is added");

// Small name differences still find it.
for (const said of ["sports court", "the sport court", "sport court speakers", "Sport court"]) {
  assert.equal(placeForVoice(said, `play music in ${said}`, [court, kitchen], []).kind, "rooms", said);
}

// Truly missing: a room Sonos listed before is "off or asleep", said plainly.
forgetSonosRooms(7);
rememberSonosRooms(7, ["Sport Court", "Kitchen"]);
const why = (spoken: string) => missingRoomReply(spoken, rememberedSonosRooms(7), true);
place = placeForVoice("the sports court speaker", "play music in the sports court", [kitchen], [phone], why);
assert.equal((place as { reply: string }).reply, "The Sport Court speaker is off or asleep right now. Check that it has power and Wi-Fi, then try again.");
// A place nobody ever had is still "can't see", with the list.
place = placeForVoice("the garage", "play music in the garage", [kitchen], [phone], why);
assert.match((place as { reply: string }).reply, /can't see the garage/i);
// Sonos not answering at all, and the room unknown: say that rather than "can't see".
assert.equal(missingRoomReply("the garage", [], false), "I couldn't reach Sonos just now, so I can't find that room. Try again in a moment.");
// A room forgotten after 30 days.
rememberSonosRooms(8, ["Patio"], 0);
assert.deepEqual(rememberedSonosRooms(8, 31 * 24 * 60 * 60_000), []);
assert.deepEqual(rememberedSonosRooms(8, 1000), ["Patio"]);

console.log("voice sonos rooms: ok");
