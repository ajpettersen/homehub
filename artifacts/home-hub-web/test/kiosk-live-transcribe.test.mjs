// Live transcription on the wall screen: the turn rules (src/lib/kioskLiveTurn.ts)
// and the stream (src/lib/kioskLiveTranscribe.ts) against a made-up socket.
import assert from "node:assert/strict";
import { EARLY_CHECK_MS } from "../src/lib/kioskTurn.ts";
import { LIVE_COMMIT_QUIET_MS, LIVE_FINISHED_QUIET_MS, LIVE_HEDGE_MS, LiveTurn } from "../src/lib/kioskLiveTurn.ts";

// Never a shorter wait than the screen's own (0.8 s, 1.2 s just after starting): see LIVE_FINISHED_QUIET_MS.
assert.ok(LIVE_FINISHED_QUIET_MS >= 1_200, "finished words don't cut the wait short");
assert.equal(LIVE_COMMIT_QUIET_MS, EARLY_CHECK_MS);
assert.ok(LIVE_HEDGE_MS > 0 && LIVE_HEDGE_MS <= 1_000);

// Commits: at the first 350 ms of each pause after talking, never twice in one pause, never without talking.
{
  const commits = [];
  const turn = new LiveTurn(n => commits.push(n));
  turn.step(false, 2_000);
  assert.deepEqual(commits, [], "nothing said, nothing committed");
  turn.step(true, 0);
  turn.step(false, 200);
  assert.deepEqual(commits, []);
  turn.step(false, 360);
  turn.step(false, 500);
  assert.deepEqual(commits, [1], "one commit a pause");
  turn.step(true, 0);
  turn.step(false, 400);
  assert.deepEqual(commits, [1, 2]);
  assert.equal(turn.asked, 2);
  // Ending: nothing new since the last commit, so nothing more.
  turn.finish();
  assert.deepEqual(commits, [1, 2]);
  // Talking that ended before any pause was long enough is committed at the end.
  turn.step(true, 0);
  turn.finish();
  assert.deepEqual(commits, [1, 2, 3]);
}
// A turn that ends with no commit at all still asks for one (all of it).
{
  const commits = [];
  const turn = new LiveTurn(n => commits.push(n));
  turn.finish();
  assert.deepEqual(commits, [1]);
}

// Words: only once every segment is back and nothing has been said since.
{
  const turn = new LiveTurn(() => undefined);
  assert.equal(turn.words(), null, "no segments yet");
  turn.step(true, 0);
  turn.step(false, 400);
  turn.step(true, 0);
  turn.step(false, 400);
  turn.segment(2, "for Saturday.");
  assert.equal(turn.words(), null, "segment 1 isn't back");
  turn.segment(1, "  What's on the calendar? ");
  assert.equal(turn.words(), "What's on the calendar? for Saturday.");
  turn.segment(7, "made up");
  assert.equal(turn.words(), "What's on the calendar? for Saturday.", "a segment never asked for is ignored");
  turn.step(true, 0);
  assert.equal(turn.words(), null, "talking again: the words so far aren't the whole thing");
}

// The decision, a pause in: finished words end the turn only at the screen's own wait; trailing words wait longer.
{
  const make = text => { const turn = new LiveTurn(() => undefined); turn.step(true, 0); turn.step(false, 400); turn.segment(1, text); return turn; };
  assert.equal(make("Set a timer for ten minutes.").decision(900), null);
  assert.equal(make("Set a timer for ten minutes.").decision(LIVE_FINISHED_QUIET_MS), "end");
  assert.equal(make("Set a timer for ten minutes.").decision(600, 600), "end", "the simulator's override");
  assert.equal(make("Remind me to").decision(900), "wait");
  assert.equal(make("What's on the calendar for...").decision(2_000), "wait");
  assert.equal(make("Homie").decision(2_000), null, "can't tell: the usual waits");
  assert.equal(make("").decision(2_000), null);
  const none = new LiveTurn(() => undefined);
  assert.equal(none.decision(5_000), null, "no words, no decision");
}

// A busy room (wake turns): the request is in, everyone else keeps talking.
{
  const { BUSY_CUT_MS, busyRequest } = await import("../src/lib/kioskLiveTurn.ts");
  const commits = [];
  const turn = new LiveTurn(n => commits.push(n));
  turn.step(true, 0, 0);
  turn.step(false, 400, 1_000); // pause: segment 1 committed at 1,000
  assert.deepEqual(commits, [1]);
  turn.step(true, 0, 1_100); // the room keeps talking
  assert.equal(turn.busyWords(1_200), null, "no words back yet");
  turn.segment(1, "What time is it?");
  assert.equal(turn.busyWords(1_000 + BUSY_CUT_MS - 20), null, "not until the room has kept talking a while");
  assert.equal(turn.busyWords(1_000 + BUSY_CUT_MS), "What time is it?", "then just the request");
  // A quiet room never gets here: nothing said after the request.
  const quiet = new LiveTurn(() => undefined);
  quiet.step(true, 0, 0); quiet.step(false, 400, 1_000); quiet.segment(1, "What time is it?");
  assert.equal(quiet.busyWords(9_000), null, "nothing said since: the usual end of turn");
  // Words that trail off wait for the rest, which may come in the next segment.
  const trailing = new LiveTurn(() => undefined);
  trailing.step(true, 0, 0); trailing.step(false, 400, 1_000); trailing.segment(1, "Remind me to");
  trailing.step(true, 0, 1_200); trailing.step(false, 400, 2_500); trailing.segment(2, "take out the trash at five.");
  trailing.step(true, 0, 2_600);
  assert.equal(trailing.busyWords(1_000 + BUSY_CUT_MS + 100), null, "the first part alone isn't a request");
  assert.equal(trailing.busyWords(2_500 + BUSY_CUT_MS), "Remind me to take out the trash at five.");
  // Only the first whole request counts: later chatter can't move it on.
  trailing.step(false, 400, 4_000); trailing.segment(3, "Mom, where are my shoes?");
  assert.equal(trailing.busyWords(9_000), "Remind me to take out the trash at five.");
  // A request whose first part isn't back yet waits.
  const slow = new LiveTurn(() => undefined);
  slow.step(true, 0, 0); slow.step(false, 400, 1_000); slow.step(true, 0, 1_100); slow.step(false, 400, 2_000);
  slow.segment(2, "What's for dinner?");
  assert.equal(slow.busyWords(9_000), null);
  assert.ok(BUSY_CUT_MS >= 2_000, "longer than a request's own pause");
  // A first part that's only a filler, a closing word or the wake name waits for the next part.
  for (const filler of ["Okay.", "Yes.", "So.", "Hey Homie.", "Thanks!", "Okay, thanks.", "Um, okay."]) {
    const t = new LiveTurn(() => undefined);
    t.step(true, 0, 0); t.step(false, 400, 1_000); t.segment(1, filler);
    t.step(true, 0, 1_100);
    assert.equal(t.busyWords(1_000 + BUSY_CUT_MS + 500), null, `"${filler}" alone isn't the request`);
    t.step(false, 400, 2_000); t.segment(2, "Set a timer for ten minutes.");
    t.step(true, 0, 2_100);
    assert.equal(t.busyWords(2_000 + BUSY_CUT_MS - 20), null, `"${filler}": the room hasn't talked long enough since the request`);
    assert.equal(t.busyWords(2_000 + BUSY_CUT_MS), `${filler} Set a timer for ten minutes.`, `"${filler}" then the request`);
  }
  // Real one- and two-word commands still end it; other short words want 3.
  for (const [text, ends] of [["Stop.", true], ["Pause.", true], ["Hey Homie, stop.", true], ["Stop, Homie.", true], ["Pause it.", true], ["Next song.", true],
    ["What time.", false], ["Hey Jarvis.", false], ["Thank you, Homie.", false], ["Got it.", false], ["What time is it?", true], ["Homie, turn it up.", true]]) {
    assert.equal(busyRequest(text), ends, text);
    const t = new LiveTurn(() => undefined);
    t.step(true, 0, 0); t.step(false, 400, 1_000); t.segment(1, text); t.step(true, 0, 1_100);
    assert.equal(t.busyWords(1_000 + BUSY_CUT_MS), ends ? text : null, text);
  }
}

// The asker pauses while the room keeps talking (step()'s `sure`): what they
// said so far is committed anyway, and askerWords() gives only their words.
{
  const { wholeAnswer, wholeRequest } = await import("../src/lib/kioskLiveTurn.ts");
  const commits = [];
  const turn = new LiveTurn(n => commits.push(n));
  let at = 0;
  const step = (talking, sure, ms) => { for (let end = at + ms; at < end; at += 20) turn.step(talking, 0, at, sure); };
  step(true, true, 1_000); // the asker
  step(true, false, LIVE_COMMIT_QUIET_MS - 40); // the kids, not long enough yet
  assert.deepEqual(commits, [], "a short gap the kids fill isn't a commit");
  step(true, true, 600); // the asker again
  assert.equal(turn.askerWords(), null, "nothing committed yet");
  step(true, false, LIVE_COMMIT_QUIET_MS + 40); // the asker stops, the kids carry on
  assert.deepEqual(commits, [1], "committed once they'd stopped as long as a pause");
  assert.equal(turn.askerWords(), null, "not back yet");
  turn.segment(1, "What's the weather tomorrow?");
  step(true, false, 2_000);
  assert.deepEqual(commits, [1], "the kids alone don't commit again");
  assert.equal(turn.askerWords(), "What's the weather tomorrow?");
  assert.ok(turn.askerQuietMs(at) >= 2_000, "how long since the asker talked");
  assert.equal(turn.words(), null, "the room hasn't stopped: no words() yet");
  // Not a whole request: wait.
  const part = new LiveTurn(() => undefined);
  part.step(true, 0, 0, true); part.step(true, 0, 400, false); part.segment(1, "Remind me to");
  assert.equal(part.askerWords(), null);
  // The asker talking again since the last commit: their words aren't all in.
  const again = new LiveTurn(() => undefined);
  again.step(true, 0, 0, true); again.step(true, 0, 400, false); again.segment(1, "What time is it?");
  assert.equal(again.askerWords(), "What time is it?");
  again.step(true, 0, 500, true);
  assert.equal(again.askerWords(), null);
  // Without `sure` (nobody's level followed) nothing changes: commits only at pauses.
  const plain = [];
  const old = new LiveTurn(n => plain.push(n));
  for (let t = 0; t < 3_000; t += 20) old.step(true, 0, t);
  assert.deepEqual(plain, []);
  assert.equal(old.askerWords(), null);
  // A follow-up's answer can be a name or a few words; a request needs more.
  for (const [text, answer, request] of [["Holden.", true, false], ["The kitchen.", true, false], ["Yes please.", true, false],
    ["Set a timer for ten minutes.", true, true], ["And one for", false, false], ["", false, false]]) {
    assert.equal(wholeAnswer(text), answer, `answer: ${text}`);
    assert.equal(wholeRequest(text), request, `request: ${text}`);
  }
  // busyWords() takes the same test: a follow-up ends on an answer.
  const follow = new LiveTurn(() => undefined);
  follow.step(true, 0, 0); follow.step(false, 400, 1_000); follow.segment(1, "Holden."); follow.step(true, 0, 1_100);
  const { BUSY_CUT_MS } = await import("../src/lib/kioskLiveTurn.ts");
  assert.equal(follow.busyWords(1_000 + BUSY_CUT_MS), null, "a name isn't a request");
  assert.equal(follow.busyWords(1_000 + BUSY_CUT_MS, BUSY_CUT_MS, wholeAnswer), "Holden.");
}

// At most 16 segments a turn (the server allows 20).
{
  const commits = [];
  const turn = new LiveTurn(n => commits.push(n));
  for (let i = 0; i < 30; i++) { turn.step(true, 0); turn.step(false, 400); }
  assert.equal(commits.length, 16);
}
console.log("live turn tests passed");

// The stream, against a made-up socket.
class FakeSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static last = null;
  readyState = 0;
  sent = [];
  listeners = {};
  constructor(url) { this.url = url; FakeSocket.last = this; }
  addEventListener(type, fn) { (this.listeners[type] ??= []).push(fn); }
  send(data) { if (this.readyState !== 1) throw new Error("not open"); this.sent.push(typeof data === "string" ? JSON.parse(data) : { bytes: data.length }); }
  close() { if (this.readyState === 3) return; this.readyState = 3; this.emit("close", {}); }
  emit(type, event) { for (const fn of this.listeners[type] ?? []) fn(event); }
  open() { this.readyState = 1; this.emit("open", {}); }
  serverSays(message) { this.emit("message", { data: JSON.stringify(message) }); }
}
globalThis.WebSocket = FakeSocket;
globalThis.window = { location: { protocol: "https:", host: "homehub.example" } };
let clock = 1_000;
globalThis.performance = { now: () => clock };
const live = await import("../src/lib/kioskLiveTranscribe.ts");

{
  assert.equal(live.liveTranscribeWanted(), true);
  const segments = [];
  let changes = 0;
  const stream = live.openLiveStream({ onSegment: (n, text) => segments.push([n, text]), onChange: () => changes++ });
  const socket = FakeSocket.last;
  assert.equal(socket.url, "wss://homehub.example/api/kiosk/voice/live");
  // Packets before anyone talks are kept, not sent.
  for (let at = 0; at < 1_000; at += 20) stream.packet(new Uint8Array(60), at);
  socket.open();
  assert.deepEqual(socket.sent, [], "nothing goes until someone talks");
  // A follow-up: talking began at 900 ms, so audio goes from 400 ms (half a second before).
  stream.send(400);
  assert.deepEqual(socket.sent[0], { t: "start" });
  assert.equal(socket.sent.filter(m => m.bytes).length, 30, "kept packets from 400 ms on");
  stream.packet(new Uint8Array(60), 1_000);
  assert.equal(socket.sent.filter(m => m.bytes).length, 31, "then each as it comes");
  clock += 300;
  socket.serverSays({ t: "ready" });
  assert.equal(stream.ready(), true);
  assert.equal(stream.stats().readyMs, 300);
  stream.commit(1);
  assert.deepEqual(socket.sent.at(-1), { t: "commit", n: 1 });
  socket.serverSays({ t: "text", n: 1, text: "Holden" });
  assert.deepEqual(segments, [[1, "Holden"]]);
  socket.serverSays({ t: "cap" });
  assert.equal(stream.usable(), true, "the 12 s cap isn't a failure");
  assert.equal(stream.stats().sentMs, 620, "400 ms to 1,000 ms, plus the last packet");
  stream.end();
  assert.deepEqual(socket.sent.at(-1), { t: "end" });
  assert.equal(stream.usable(), false);
  assert.equal(stream.failure(), null, "ending isn't failing");
  assert.ok(changes >= 1);
}

// A tap turn sends from the start, and commands before the socket opens wait for it.
{
  const stream = live.openLiveStream({ onSegment: () => undefined, onChange: () => undefined });
  const socket = FakeSocket.last;
  stream.packet(new Uint8Array(60), 0);
  stream.send(0);
  stream.commit(1);
  assert.deepEqual(socket.sent, []);
  socket.open();
  assert.deepEqual(socket.sent.map(m => m.t ?? "audio"), ["start", "audio", "commit"]);
  stream.end();
}

// Failures: the turn falls back, and the next tries wait.
{
  const stream = live.openLiveStream({ onSegment: () => undefined, onChange: () => undefined });
  FakeSocket.last.open();
  stream.send(0);
  FakeSocket.last.serverSays({ t: "failed", n: 1 });
  assert.equal(stream.usable(), false);
  assert.equal(stream.failure(), live.LIVE_FALLBACK.failed);
  assert.equal(live.liveTranscribeWanted(), false, "a failure waits before trying again");
  clock += 31_000;
  assert.equal(live.liveTranscribeWanted(), true);

  const refused = live.openLiveStream({ onSegment: () => undefined, onChange: () => undefined });
  FakeSocket.last.close();
  assert.equal(refused.failure(), live.LIVE_FALLBACK.connect, "closed before it was ready: couldn't connect");
  clock += 31_000;
  assert.equal(live.liveTranscribeWanted(), false, "two in a row wait longer (60 s)");
  clock += 30_000;
  assert.equal(live.liveTranscribeWanted(), true);

  const ready = live.openLiveStream({ onSegment: () => undefined, onChange: () => undefined });
  FakeSocket.last.open();
  FakeSocket.last.serverSays({ t: "ready" });
  FakeSocket.last.close();
  assert.equal(ready.failure(), live.LIVE_FALLBACK.closed);

  const slow = live.openLiveStream({ onSegment: () => undefined, onChange: () => undefined });
  FakeSocket.last.open();
  FakeSocket.last.serverSays({ t: "ready" });
  clock += 10 * 60_000;
  slow.fail(live.LIVE_FALLBACK.slow);
  assert.equal(slow.failure(), live.LIVE_FALLBACK.slow);
  assert.equal(live.liveTranscribeWanted(), true, "a slow turn isn't the stream's fault");

  const limited = live.openLiveStream({ onSegment: () => undefined, onChange: () => undefined });
  FakeSocket.last.open();
  FakeSocket.last.serverSays({ t: "limit" });
  assert.equal(limited.failure(), live.LIVE_FALLBACK.limit);

  clock += 60 * 60_000;
  const off = live.openLiveStream({ onSegment: () => undefined, onChange: () => undefined });
  FakeSocket.last.open();
  FakeSocket.last.serverSays({ t: "off" });
  assert.equal(off.failure(), live.LIVE_FALLBACK.off);
  clock += 9 * 60_000;
  assert.equal(live.liveTranscribeWanted(), false, "switched off: not asked again for 10 minutes");
  clock += 2 * 60_000;
  assert.equal(live.liveTranscribeWanted(), true);
}
assert.ok(live.liveStreamsOpened() >= 7);
console.log("live stream tests passed");
