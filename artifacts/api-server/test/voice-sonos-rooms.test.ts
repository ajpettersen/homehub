// "Homie can't see the Sport Court speaker": voice's Sonos rooms when Sonos's own
// list isn't there (src/lib/voiceSonosRooms.ts), and the plainer replies.
import assert from "node:assert/strict";
import { placeForVoice } from "../src/lib/voicePlaces";
import { forgetSonosRooms, missingRoomReply, rememberSonosRooms, rememberedSonosRooms } from "../src/lib/voiceSonosRooms";

const court = { id: "RINCON_COURT01400", name: "Sport Court", groupId: "RINCON_COURT01400" };
const kitchen = { id: "RINCON_KITCH01400", name: "Kitchen", groupId: "RINCON_KITCH01400" };
const phone = { id: "p1", name: "Emily's iPhone", type: "Smartphone" };

// The bug: Sonos's list missing (outage, or the first minute after a deploy), Spotify not listing the room.
let place = placeForVoice("the sport court speaker", "play music in the sport court", [], [phone]);
assert.equal(place.kind, "reply");
assert.match((place as { reply: string }).reply, /can't see the sport court/i, "the old reply, with nothing better to go on");

// Through a Sonos outage voice still has the rooms Sonos listed last time (getSonosState keeps them):
// the named room is found, and the route plays only through the relay or says Sonos isn't answering.
place = placeForVoice("the sport court speaker", "play music in the sport court", [court, kitchen], [phone]);
assert.equal(place.kind, "rooms");
assert.deepEqual((place as { rooms: Array<{ id: string }> }).rooms.map(room => room.id), [court.id]);

// Small name differences still find it.
for (const said of ["sports court", "the sport court", "sport court speakers", "Sport court"]) {
  assert.equal(placeForVoice(said, `play music in ${said}`, [court, kitchen], []).kind, "rooms", said);
}

// Truly missing: a room Sonos listed before is "off or asleep", said plainly.
forgetSonosRooms(7);
rememberSonosRooms(7, ["Sport Court", "Kitchen"]);
const why = (spoken: string) => missingRoomReply(spoken, rememberedSonosRooms(7), null);
place = placeForVoice("the sports court speaker", "play music in the sports court", [kitchen], [phone], why);
assert.equal((place as { reply: string }).reply, "The Sport Court speaker is off or asleep right now. Check that it has power and Wi-Fi, then try again.");
// A place nobody ever had is still "can't see", with the list.
place = placeForVoice("the garage", "play music in the garage", [kitchen], [phone], why);
assert.match((place as { reply: string }).reply, /can't see the garage/i);
// No room list from Sonos at all, and the room unknown: say why Sonos can't be used rather than "can't see".
assert.equal(missingRoomReply("the garage", [], "Sonos isn't answering right now."), "Sonos isn't answering right now.");
assert.equal(missingRoomReply("the garage", [], null), null);
// Forgotten when Sonos is disconnected.
forgetSonosRooms(7);
assert.equal(missingRoomReply("sport court", rememberedSonosRooms(7), null), null);
// A room forgotten after 30 days.
rememberSonosRooms(8, ["Patio"], 0);
assert.deepEqual(rememberedSonosRooms(8, 31 * 24 * 60 * 60_000), []);
assert.deepEqual(rememberedSonosRooms(8, 1000), ["Patio"]);

console.log("voice sonos rooms: ok");
