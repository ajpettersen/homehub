// The order of the app's weight requests (src/lib/weightQueue.ts): a save wins over a removal of the same weight.
import assert from "node:assert/strict";
import { WeightQueue } from "../src/lib/weightQueue.ts";

const t = (exerciseId, memberId = "1") => ({ workoutId: "9", exerciseId, memberId, name: "AJ", lbs: 60 });
function fakeServer() {
  const log = [];
  const gates = [];
  let hold = false;
  let failNext = false;
  const put = body => {
    log.push(`start ${body.exerciseId}:${body.memberId}=${body.lbs}`);
    const done = () => { log.push(`end ${body.exerciseId}:${body.memberId}=${body.lbs}`); if (failNext) { failNext = false; return { ok: false, error: "no" }; } return { ok: true }; };
    if (!hold) return Promise.resolve(done());
    return new Promise(resolve => gates.push(() => resolve(done())));
  };
  return { log, put, holdOn: () => { hold = true; }, release: () => { hold = false; while (gates.length) gates.shift()(); }, failNext: () => { failNext = true; } };
}

// Remove, then save the same one within the Undo time: the removal is never sent; the other removal still goes.
{
  const server = fakeServer();
  const queue = new WeightQueue(server.put);
  queue.remove(t("a"));
  queue.remove(t("b"));
  assert.equal(queue.waiting.length, 2);
  const saved = await queue.save({ workoutId: "9", exerciseId: "a", memberId: "1", lbs: 75 });
  assert.equal(saved.ok, true);
  assert.equal(saved.kept?.exerciseId, "a", "the old weight was never removed");
  assert.deepEqual(queue.waiting.map(item => item.exerciseId), ["b"], "only that one is taken back; the line counts 1");
  assert.equal(queue.hides({ workoutId: "9", exerciseId: "a", memberId: "1" }), false, "the new weight shows");
  await queue.flush();
  assert.deepEqual(server.log, ["start a:1=75", "end a:1=75", "start b:1=null", "end b:1=null"], "a's removal never sent");
  assert.equal(queue.waiting.length, 0);
}

// A removal already on its way: the save waits for it, so it lands last.
{
  const server = fakeServer();
  const queue = new WeightQueue(server.put);
  queue.remove(t("a"));
  server.holdOn();
  const flushing = queue.flush();
  assert.equal(queue.hides({ workoutId: "9", exerciseId: "a", memberId: "1" }), true, "hidden while on its way");
  const saving = queue.save({ workoutId: "9", exerciseId: "a", memberId: "1", lbs: 75 });
  await new Promise(resolve => setTimeout(resolve, 5));
  assert.deepEqual(server.log, ["start a:1=null"], "the save hasn't started");
  server.release();
  await flushing;
  const saved = await saving;
  assert.equal(saved.ok, true);
  assert.equal(saved.kept, null);
  assert.deepEqual(server.log, ["start a:1=null", "end a:1=null", "start a:1=75", "end a:1=75"], "removal, then the save");
}

// A failed save says what is true: the old weight kept (removal taken back) or removed (it had gone).
{
  const server = fakeServer();
  const queue = new WeightQueue(server.put);
  queue.remove(t("a"));
  server.failNext();
  const kept = await queue.save({ workoutId: "9", exerciseId: "a", memberId: "1", lbs: 75 });
  assert.equal(kept.ok, false);
  assert.equal(kept.kept?.lbs, 60, "60 lb is still saved");
  assert.equal(kept.removed, false);
  queue.remove(t("a"));
  await queue.flush();
  server.failNext();
  const gone = await queue.save({ workoutId: "9", exerciseId: "a", memberId: "1", lbs: 75 });
  assert.equal(gone.ok, false);
  assert.equal(gone.kept, null);
  assert.equal(server.log.filter(line => line === "start a:1=null").length, 1, "each removal sent once");
}

// Undo sends nothing; a duplicate removal waits once.
{
  const server = fakeServer();
  const queue = new WeightQueue(server.put);
  assert.equal(queue.remove(t("a")), true);
  assert.equal(queue.remove(t("a")), false);
  queue.undo();
  await queue.flush();
  assert.deepEqual(server.log, []);
}
// A removal that went through stays hidden until the list is read again (no flash of the old number), even if that
// read fails; a new weight saved meanwhile shows at once.
{
  const server = fakeServer();
  const queue = new WeightQueue(server.put);
  const a = { workoutId: "9", exerciseId: "a", memberId: "1" };
  queue.remove(t("a"));
  await queue.flush();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(queue.hides(a), true, "answered, not yet re-read: still hidden");
  queue.read("8");
  assert.equal(queue.hides(a), true, "another workout's read changes nothing");
  queue.read("9");
  assert.equal(queue.hides(a), false, "read again: the list itself no longer has it");

  queue.remove(t("a"));
  await queue.flush();
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(queue.hides(a), true, "a failed read (no read call) keeps it hidden, never shown as still saved");
  const saved = await queue.save({ ...a, lbs: 80 });
  assert.equal(saved.ok, true);
  assert.equal(queue.hides(a), false, "a new weight saved meanwhile shows at once");
}

// The removal succeeds, then the save fails: the words say it was removed, and it stays hidden (it is gone).
{
  const server = fakeServer();
  const queue = new WeightQueue(server.put);
  const a = { workoutId: "9", exerciseId: "a", memberId: "1" };
  queue.remove(t("a"));
  server.holdOn();
  const flushing = queue.flush();
  const saving = queue.save({ ...a, lbs: 75 });
  await new Promise(resolve => setTimeout(resolve, 5)); // the removal is at the server, held
  assert.deepEqual(server.log, ["start a:1=null"]);
  server.release(); // the removal answers ok here, synchronously
  server.failNext(); // so the next request, the save, is the one that fails
  await flushing;
  const saved = await saving;
  assert.equal(saved.ok, false);
  assert.equal(saved.removed, true, "it says the old weight was removed");
  assert.equal(saved.kept, null);
  assert.equal(queue.hides(a), true, "and doesn't show it as if still saved");
  assert.deepEqual(server.log, ["start a:1=null", "end a:1=null", "start a:1=75", "end a:1=75"]);
}
console.log("weight queue tests passed");
