import assert from "node:assert/strict";
import { cameraReply, mightBeAboutCameras, parseCameraPhrase, type VoiceCamera } from "../src/lib/voiceCameras";
import { parseVoiceCommand, voiceNeedsAi } from "../src/lib/voiceCommands";
import { CAMERA_AGAIN_MS, forgetCamerasShown, lastCameraShown, noteCameraShown } from "../src/lib/voiceCameraMemory";
import { VOICE_AI_TOOLS, systemPrompt } from "../src/lib/voiceAi";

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
assert.equal(keys("the sport court please"), null);
assert.equal(keys("put on some music"), null, "a weak cue needs 'camera', 'back' or 'again'");
assert.equal(keys("put on the sport court"), null);
assert.equal(keys("turn on the sport court"), null);
assert.equal(keys("go to the calendar"), null);
assert.equal(keys("bring back the calendar"), null);
assert.equal(keys("play it again"), null);
assert.equal(keys("say that again"), null);
assert.equal(keys("is anyone home"), null);
assert.equal(keys("what's going on in the world"), null);
assert.equal(keys("the camera store is on the sport court road"), null, "no cue: only a camera's whole name");

// Asking again, the ways the owner might (2026-12-12: these went to the AI, which said it couldn't).
for (const said of [
  "show me the sport court again", "show me the sport court 1 more time", "now show me the sport court",
  "okay show me the sport court again please", "put the sport court back up", "put the sport court camera on",
  "bring the sport court back", "bring back the sport court", "go back to the sport court", "turn on the sport court camera",
  "sport court camera", "the sport court camera please", "sport court again", "let me see the sport court",
  "open the sport court", "is anyone in the sport court", "is there anybody out on the sport court",
  "what's going on in the sport court", "who's in the sport court", "get the sport court camera",
]) assert.deepEqual(keys(said), ["k-court"], said);
assert.deepEqual(keys("show me ring"), ["k-door", "k-court", "k-cabin1", "k-cabin2"], "'Ring' alone means the cameras");
assert.deepEqual(keys("cameras"), ["k-door", "k-court", "k-cabin1", "k-cabin2"]);
assert.equal(keys("ring"), null);
assert.equal(keys("show me the ring calendar"), null);

// The owner's words on 2026-12-12: "play the video on ring on the cabin lake side".
for (const said of [
  "play the video on ring on the cabin lake side", "play the ring video of the cabin lake side", "play the cabin lake side camera",
  "play the video on the cabin lakeside", "show me the video on ring on the cabin lake side", "put on the ring video at the cabin lake side",
  "play the live view of the cabin lake side", "watch the feed from the cabin lake side", "play the lake side video",
]) assert.deepEqual(keys(said), ["k-cabin2"], said);
// Ring's own name run together, or shorter than what was said.
const lakeside: VoiceCamera[] = [{ key: "k-lake", name: "Lakeside", kind: "camera" }, { key: "k-court", name: "Sport Court", kind: "camera" }];
assert.deepEqual(keys("play the video on ring on the cabin lake side", lakeside), ["k-lake"]);
assert.deepEqual(keys("show me the lake side", lakeside), ["k-lake"]);
assert.deepEqual(keys("play the video on ring at the cabin", cameras), ["k-cabin1", "k-cabin2"], "two at the cabin: the screen asks which");
// "Play" stays music's word without video/ring/camera and an allowed camera's name.
for (const said of [
  "play taylor swift in the sport court", "play music at the cabin", "play music in the cabin lake side", "play video games by lana del rey",
  "play ring of fire", "play the video", "play live music in the sport court", "play it again", "play the sport court again",
  "play the garage video", "play some music on the cabin lake side speaker", "start the dishwasher video",
]) {
  assert.equal(keys(said), null, said);
  assert.notEqual(parseVoiceCommand(said, { cameras, roomNames: ["Sport Court", "Kitchen"] }).type, "camera.show", said);
}
assert.equal(parseVoiceCommand("Play the video on Ring on the cabin lake side.", { cameras, roomNames: ["Sport Court", "Kitchen"] }).type, "camera.show");
// A camera that exists but isn't allowed is never confirmed: the answer only names the allowed ones.
assert.deepEqual(parseCameraPhrase("show me the cabin lake side camera", lakeside.slice(1))?.offer, ["Sport Court"]);
assert.equal(keys("play the video on ring on the cabin lake side", lakeside.slice(1)), null);

// "Show it again": the camera this screen showed in the last few minutes, if it's still allowed.
const again = (text: string, last: string | null, list = cameras) => parseCameraPhrase(text, list, last)?.cameras.map(camera => camera.key) ?? null;
for (const said of ["show it again", "show me again", "show me that again", "put it back up", "bring it back", "show it", "open it again", "show me the camera again", "can i see it again", "show that one again"]) {
  assert.deepEqual(again(said, "k-court"), ["k-court"], said);
}
for (const said of ["watch this", "see that", "open it", "check it", "look at that", "get it", "put it on"]) assert.equal(again(said, "k-court"), null, `${said}: heard in passing, not a re-ask`);
assert.equal(keys("camera"), null, "one word with no cue opens nothing");
assert.equal(keys("is the camera on"), null);
assert.equal(again("show it again", null), null, "nothing was shown lately: not a camera phrase");
assert.equal(again("show it again", "k-gone"), null, "the last one isn't allowed anymore");
assert.equal(again("show me", "k-court"), null, "needs 'it' or 'again'");
assert.equal(again("again", "k-court"), null, "needs a cue");
assert.equal(again("do it again", "k-court"), null);
assert.equal(again("play it again", "k-court"), null);
assert.deepEqual(again("show me the front door again", "k-court"), ["k-door"], "a name wins over 'again'");
assert.equal(lastCameraShown(7, 1_000), null);
noteCameraShown(7, "k-court", 1_000);
assert.equal(lastCameraShown(7, 1_000 + CAMERA_AGAIN_MS), "k-court");
assert.equal(lastCameraShown(8, 2_000), null, "per household");
assert.equal(lastCameraShown(7, 1_001 + CAMERA_AGAIN_MS), null, "forgotten after a few minutes");
forgetCamerasShown();
// A camera the wall screen isn't allowed to show is never in the answer.
assert.deepEqual(keys("show me the garage"), [], "a camera place that isn't allowed: a polite no");
// "Show me the driveway" with the driveway camera not allowed here: says so, names only the allowed ones, never sent to the AI.
const courtOnly: VoiceCamera[] = [{ key: "k-court", name: "Sport Court", kind: "camera" }];
for (const said of ["show me the driveway", "Can you show me the driveway?", "pull up the back yard", "who's at the front door", "check the garage door", "is anyone on the porch", "look at the cabin driveway"]) {
  const action = parseVoiceCommand(said, { cameras: courtOnly, roomNames: ["Sport Court", "Kitchen"] });
  assert.equal(action.type, "camera.show", said);
  assert.deepEqual(action.type === "camera.show" && action.cameras, [], said);
  assert.equal(action.type === "camera.show" && action.named, true, said);
  assert.equal(voiceNeedsAi(action, said), false, said);
}
const noDriveway = parseCameraPhrase("show me the driveway", courtOnly)!;
assert.equal(cameraReply(noDriveway), "That camera isn't on the wall screen. A parent can turn it on in the HomeHub app. I can show the sport court.");
// The same answer whatever cameras the household has: it never says which other cameras exist.
assert.equal(cameraReply(parseCameraPhrase("show me the driveway", [])!), "That camera isn't on the wall screen. A parent can turn it on in the HomeHub app.");
assert.equal(cameraReply(parseCameraPhrase("show me the mudroom", [])!), cameraReply(parseCameraPhrase("show me the driveway", [])!));
assert.equal(cameraReply(parseCameraPhrase("show me the garage camera", courtOnly)!), cameraReply(noDriveway), "asking with the word camera answers the same");
// Not taken over: other screens, opening things, music, and places only a camera word makes a camera.
for (const said of ["show me the calendar", "open the garage", "open the garage door", "play music on the deck", "show me the cabin", "who's at the cabin this weekend", "what's for dinner", "remind me to check the mailbox at 5", "check the mailbox", "see the lake", "look at the pool"]) {
  const action = parseVoiceCommand(said, { cameras: courtOnly, roomNames: ["Sport Court", "Deck"] });
  assert.notEqual(action.type === "camera.show" && action.named, true, said);
}
assert.deepEqual(keys("show me the garage camera"), [], "asked for a camera by name: a polite no, not a guess");
assert.deepEqual(parseCameraPhrase("show me the garage camera", cameras)?.offer, ["Front Door", "sport court", "Cabin Driveway", "Cabin Lake Side"], "the answer names the ones it can show");
assert.equal(voiceNeedsAi(parseVoiceCommand("show me the garage camera", { cameras }), "show me the garage camera"), false, "answered plainly, not sent to the AI");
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
assert.equal(cameraReply({ type: "camera.show", cameras: [], offer: [] }), cameraReply({ type: "camera.show", cameras: [] }));
assert.equal(cameraReply({ type: "camera.show", cameras: [], offer: ["Sport Court Cam"] }), 'I can show the sport court here. Say "show me the sport court".');
assert.equal(cameraReply({ type: "camera.show", cameras: [], offer: ["Front Door", "Sport Court", "Cabin"] }), 'I can show the front door, the sport court or the cabin here. Say "show me" and the one you want.');
assert.equal(parseVoiceCommand("remind me to check the sport court camera at 5", { cameras }).type, "reminder.add");
assert.equal(parseVoiceCommand("set a timer for 5 minutes", { cameras, lastCameraKey: "k-court" }).type, "timer.start");
assert.equal(parseVoiceCommand("play that again", { cameras, lastCameraKey: "k-court" }).type === "camera.show", false);
assert.equal(parseVoiceCommand("turn it back up", { cameras, lastCameraKey: "k-court" }).type === "camera.show", false, "that's the volume");

// The AI step is told the allowed names and how to answer, and still has no camera tool.
assert.ok(/show me the/.test(systemPrompt(true)) && /can't open a camera/.test(systemPrompt(true)));
assert.ok(!VOICE_AI_TOOLS.some(tool => /camera|doorbell|\bring\b/i.test(JSON.stringify(tool))), "no camera tool");

console.log("voice-cameras: ok");
