import assert from "node:assert/strict";
import { mightBeAboutRooms, parseRoomPhrase, resolveRooms, roomCommands, roomNamedIn, roomReply } from "../src/lib/voiceSonos";

const ROOMS = ["Kitchen", "Living Room", "Basement", "Upstairs Bath", "Upstairs Hall", "Kids Room"];
const parse = (text: string) => parseRoomPhrase(text, ROOMS);

// The owner's examples.
assert.deepEqual(parse("play it everywhere"), { type: "rooms.everywhere" });
assert.deepEqual(parse("everywhere"), { type: "rooms.everywhere" });
assert.deepEqual(parse("play the music in every room"), { type: "rooms.everywhere" });
assert.deepEqual(parse("add the kitchen"), { type: "rooms.add", rooms: ["Kitchen"] });
assert.deepEqual(parse("play it in the kitchen too"), { type: "rooms.add", rooms: ["Kitchen"] });
assert.deepEqual(parse("add the kitchen and the basement"), { type: "rooms.add", rooms: ["Kitchen", "Basement"] });
assert.deepEqual(parse("play this in the basement"), { type: "rooms.move", rooms: ["Basement"] });
assert.deepEqual(parse("move the music to the living room"), { type: "rooms.move", rooms: ["Living Room"] });
assert.deepEqual(parse("play it in the living room instead"), { type: "rooms.move", rooms: ["Living Room"] });
assert.deepEqual(parse("turn the kitchen down"), { type: "rooms.volume", rooms: ["Kitchen"], change: "down", percent: 10 });
assert.deepEqual(parse("turn up the basement"), { type: "rooms.volume", rooms: ["Basement"], change: "up", percent: 10 });
assert.deepEqual(parse("make the kitchen louder"), { type: "rooms.volume", rooms: ["Kitchen"], change: "up", percent: 10 });
assert.deepEqual(parse("the kitchen is too loud"), { type: "rooms.volume", rooms: ["Kitchen"], change: "down", percent: 10 });
assert.deepEqual(parse("turn the kitchen down a lot"), { type: "rooms.volume", rooms: ["Kitchen"], change: "down", percent: 20 });
assert.deepEqual(parse("stop the music upstairs"), { type: "rooms.stop", rooms: ["Upstairs Bath", "Upstairs Hall"] });
assert.deepEqual(parse("turn off the kids room"), { type: "rooms.stop", rooms: ["Kids Room"] });
assert.deepEqual(parse("stop the music in the kids room"), { type: "rooms.stop", rooms: ["Kids Room"] });
assert.deepEqual(parse("remove the basement"), { type: "rooms.stop", rooms: ["Basement"] });
assert.deepEqual(parse("take the kitchen out"), { type: "rooms.stop", rooms: ["Kitchen"] });

// Plain music commands stay plain music commands.
for (const text of ["stop the music", "pause", "turn it down", "turn the music down", "turn the volume up", "play some music", "play taylor swift",
  "stop", "turn off the lights", "add milk to the grocery list", "remove the chores", "move the dentist to tuesday", "louder", "make it louder"]) {
  assert.equal(parse(text), null, text);
}
assert.equal(parseRoomPhrase("play it everywhere", []), null, "no Sonos rooms, no rooms actions");
assert.equal(parse("play this in the garage"), null, "an unknown room isn't guessed");

// Names.
assert.deepEqual(resolveRooms("the living room", ROOMS), ["Living Room"]);
assert.deepEqual(resolveRooms("living", ROOMS), ["Living Room"]);
assert.deepEqual(resolveRooms("kid's room", ["Kid's Room"]), ["Kid's Room"]);
assert.deepEqual(resolveRooms("basements", ROOMS), ["Basement"]);
assert.deepEqual(resolveRooms("music", ROOMS), []);

// Actions become the screen's own commands.
const ids = ROOMS.map((name, i) => ({ id: `RINCON_${i}`, name }));
assert.deepEqual(roomCommands({ type: "rooms.everywhere" }, ids), [{ kind: "everywhere", roomId: null }]);
assert.deepEqual(roomCommands({ type: "rooms.move", rooms: ["Basement", "Kitchen"] }, ids), [
  { kind: "move", toRoomId: "RINCON_2", fromRoomId: null },
  { kind: "add", roomId: "RINCON_0", toRoomId: "RINCON_2" },
]);
assert.deepEqual(roomCommands({ type: "rooms.volume", rooms: ["Kitchen"], change: "down", percent: 10 }, ids), [{ kind: "volumeBy", roomId: "RINCON_0", delta: -10 }]);
assert.deepEqual(roomCommands({ type: "rooms.stop", rooms: ["Nowhere"] }, ids), []);
assert.equal(roomReply({ type: "rooms.stop", rooms: ["Upstairs Bath", "Upstairs Hall"] }), "Stopped the music in the Upstairs Bath and the Upstairs Hall.");

// Whole words only, so a room "Den" isn't named by "dentist".
assert.equal(roomNamedIn("Den", "turn off my dentist reminder"), false);
assert.equal(roomNamedIn("Den", "stop the music in the den"), true);
assert.equal(roomNamedIn("Upstairs Bath", "stop the music upstairs"), true);
assert.equal(roomNamedIn("Bath", "it's bathtime"), false);
assert.equal(roomNamedIn("Kids Room", "turn up the kid's music"), false);
assert.equal(roomNamedIn("Kids Room", "turn up the kids"), true);

// Spoken names are clipped and capped.
const many = Array.from({ length: 9 }, (_, i) => `Room ${i} ${"x".repeat(60)}<script>`);
const reply = roomReply({ type: "rooms.stop", rooms: many });
assert.ok(!reply.includes("<"), "no markup read aloud");
assert.match(reply, /and 3 more\.$/);
assert.ok(reply.length < 400);

// Only room-ish requests look Sonos up.
assert.equal(mightBeAboutRooms("set a timer for 10 minutes"), false);
assert.equal(mightBeAboutRooms("Emmy finished the dishes"), false);
assert.equal(mightBeAboutRooms("play it everywhere"), true);
assert.equal(mightBeAboutRooms("add the kitchen"), true);

console.log("voice-sonos tests passed");
