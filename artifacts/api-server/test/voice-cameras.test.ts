import assert from "node:assert/strict";
import { cameraReply, mightBeAboutCameras, parseCameraPhrase, type VoiceCamera } from "../src/lib/voiceCameras";
import { parseVoiceCommand, voiceNeedsAi } from "../src/lib/voiceCommands";

const cameras: VoiceCamera[] = [
  { key: "k-door", name: "Front Door", kind: "doorbell" },
  { key: "k-court", name: "sport court", otherNames: ["Sport Court Cam"], kind: "camera" },
  { key: "k-cabin1", name: "Cabin Driveway", kind: "camera" },
  { key: "k-cabin2", name: "Cabin Lake Side", kind: "camera" },
];
const keys = (text: string, list = cameras) => parseCameraPhrase(text, list)?.cameras.map(camera => camera.key) ?? null;

// The owner's own phrases.
assert.deepEqual(keys("show me the sport court"), ["k-court"]);
assert.deepEqual(keys("pull up the ring camera in the sport court"), ["k-court"]);
assert.deepEqual(keys("show me the front door"), ["k-door"]);
assert.deepEqual(keys("show me the doorbell"), ["k-door"]);
assert.deepEqual(keys("show me the cabin"), ["k-cabin1", "k-cabin2"], "two cameras at the cabin: the screen asks which");
assert.deepEqual(keys("show me the cabin driveway"), ["k-cabin1"]);
// Other ways of saying it.
assert.deepEqual(keys("can you show me the sport court camera"), ["k-court"]);
assert.deepEqual(keys("let me see the sport court"), ["k-court"]);
assert.deepEqual(keys("open the front door camera"), ["k-door"]);
assert.deepEqual(keys("check on the sport court"), ["k-court"]);
assert.deepEqual(keys("who's at the front door"), ["k-door"]);
assert.deepEqual(keys("show me the sport court cam"), ["k-court"], "Ring's own name still works after a rename");
assert.deepEqual(keys("show me the cameras"), ["k-door", "k-court", "k-cabin1", "k-cabin2"]);
assert.deepEqual(keys("pull up the sporkord camera"), ["k-court"], "misheard, with the word camera");

// Not cameras: nothing named, or no cue.
assert.equal(keys("show me the calendar"), null);
assert.equal(keys("show me the weather"), null);
assert.equal(keys("what's for dinner"), null);
assert.equal(keys("the sport court"), null, "a name alone opens nothing");
assert.equal(keys("play music in the sport court"), null);
assert.equal(keys("sport court camera please"), null);
// A camera the wall screen isn't allowed to show is never in the answer.
assert.equal(keys("show me the garage"), null);
assert.deepEqual(keys("show me the garage camera"), [], "asked for a camera by name: a polite no, not a guess");
assert.equal(keys("show me the sport court", []), null);
assert.deepEqual(keys("show me the sport court camera", []), []);

assert.ok(mightBeAboutCameras("show me the calendar"));
assert.ok(!mightBeAboutCameras("set a timer for 5 minutes"));

// Through the whole parser, and never handed to the AI.
const shown = parseVoiceCommand("Show me the sport court.", { cameras });
assert.deepEqual(shown, { type: "camera.show", cameras: [{ key: "k-court", name: "sport court" }] });
assert.equal(voiceNeedsAi(shown, "Show me the sport court."), false);
assert.equal(parseVoiceCommand("show me the calendar", { cameras }).type, "read");
assert.notEqual(parseVoiceCommand("show me the sport court", {}).type, "camera.show", "no allowed cameras, no camera action");
assert.equal(parseVoiceCommand("remind me to check the sport court at 5", { cameras }).type, "reminder.add");
assert.equal(parseVoiceCommand("play music in the sport court", { cameras }).type === "camera.show", false);

assert.equal(cameraReply({ type: "camera.show", cameras: [{ key: "k", name: "Sport Court Cam" }] }), "Here's the sport court camera.");
assert.equal(cameraReply({ type: "camera.show", cameras: [{ key: "a", name: "A" }, { key: "b", name: "B" }] }), "There are 2. Tap the one you want.");
assert.match(cameraReply({ type: "camera.show", cameras: [] }), /can't show that camera/);

console.log("voice-cameras: ok");
