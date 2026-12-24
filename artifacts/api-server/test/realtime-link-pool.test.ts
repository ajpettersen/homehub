// Realtime connections opened ahead of a reply (lib/realtimeLinkPool.ts): kept
// per model, since Homie's hype style speaks with a larger model than calm.
import assert from "node:assert/strict";
import { createRealtimeLinkPool } from "../src/lib/realtimeLinkPool";
import { SPEECH_HYPE_MODEL, SPEECH_MODEL, speechModelFor } from "../src/lib/voiceSpeech";
import type { RealtimeLink } from "../src/lib/voiceSpeech";

let failures = 0;
async function check(name: string, fn: () => Promise<void>) {
  try {
    await fn();
  } catch (err) {
    failures++;
    console.error(`FAIL: ${name}`);
    console.error(err);
  }
}

interface FakeLink extends RealtimeLink { model: string; closed: boolean; fail(): void }

function fakeOpener(options: { refuse?: boolean } = {}) {
  const opened: FakeLink[] = [];
  const open = async (model: string): Promise<RealtimeLink> => {
    await new Promise(resolve => setTimeout(resolve, 1));
    if (options.refuse) throw new Error("refused");
    let onError: ((error: Error) => void) | null = null;
    const link: FakeLink = {
      model,
      closed: false,
      send() {},
      onEvent() {},
      onError(handler) { onError = handler; },
      close() { link.closed = true; },
      fail() { onError?.(new Error("dropped")); },
    };
    opened.push(link);
    return link;
  };
  return { open, opened };
}

const settle = () => new Promise(resolve => setTimeout(resolve, 10));

await check("each style's model gets its own connections; taking one model's never spends or closes the other's", async () => {
  assert.notEqual(speechModelFor("hype"), speechModelFor("calm"));
  const { open, opened } = fakeOpener();
  const pool = createRealtimeLinkPool(open, { max: 2, idleMs: 60_000 });
  pool.warm(SPEECH_MODEL);
  pool.warm(SPEECH_MODEL); // already opening two: no more
  await settle();
  assert.equal(opened.length, 2);
  assert.equal(pool.size(SPEECH_MODEL), 2);

  assert.equal(pool.take(SPEECH_HYPE_MODEL), null, "no hype connection yet");
  assert.equal(pool.size(SPEECH_MODEL), 2, "calm's are still there");
  assert.ok(opened.every(link => !link.closed));

  pool.warm(SPEECH_HYPE_MODEL);
  await settle();
  assert.equal(pool.size(SPEECH_HYPE_MODEL), 2);
  const hype = pool.take(SPEECH_HYPE_MODEL) as FakeLink;
  assert.equal(hype.model, SPEECH_HYPE_MODEL);
  const calm = pool.take(SPEECH_MODEL) as FakeLink;
  assert.equal(calm.model, SPEECH_MODEL);
  assert.equal(pool.size(SPEECH_MODEL), 1);
  assert.equal(pool.size(SPEECH_HYPE_MODEL), 1);
  assert.ok(!hype.closed && !calm.closed, "a taken connection is the caller's to close");
});

await check("a connection that dropped is never handed out, and is closed", async () => {
  const { open, opened } = fakeOpener();
  const pool = createRealtimeLinkPool(open, { max: 2, idleMs: 60_000 });
  pool.warm(SPEECH_HYPE_MODEL);
  await settle();
  opened[0].fail();
  const taken = pool.take(SPEECH_HYPE_MODEL) as FakeLink;
  assert.equal(taken, opened[1]);
  assert.ok(opened[0].closed);
  assert.equal(pool.take(SPEECH_HYPE_MODEL), null);
});

await check("unused connections close after the idle time", async () => {
  const { open, opened } = fakeOpener();
  const pool = createRealtimeLinkPool(open, { max: 2, idleMs: 20 });
  pool.warm(SPEECH_MODEL);
  await settle();
  assert.equal(pool.size(SPEECH_MODEL), 2);
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(pool.size(SPEECH_MODEL), 0);
  assert.ok(opened.every(link => link.closed));
  assert.equal(pool.take(SPEECH_MODEL), null);
});

await check("a refused open frees its place, so the next warm tries again", async () => {
  const refusing = fakeOpener({ refuse: true });
  const pool = createRealtimeLinkPool(refusing.open, { max: 2, idleMs: 60_000 });
  pool.warm(SPEECH_MODEL);
  await settle();
  assert.equal(pool.size(SPEECH_MODEL), 0);
  let tries = 0;
  const counting = createRealtimeLinkPool(async model => { tries++; return refusing.open(model); }, { max: 2 });
  counting.warm(SPEECH_MODEL);
  await settle();
  counting.warm(SPEECH_MODEL);
  await settle();
  assert.equal(tries, 4, "two tries each time, never more than two at once");
});

if (failures) {
  console.error(`${failures} realtime link pool test(s) failed`);
  process.exit(1);
}
console.log("realtime link pool tests passed");
