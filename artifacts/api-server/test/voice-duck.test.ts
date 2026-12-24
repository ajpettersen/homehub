import assert from "node:assert/strict";
import { DUCK_EVERY_MS, DUCK_HARD_MAX_MS, duckMusic, forgetDuck, forgetDuckIn, planRestore, duckedVolume, isDucked, planDuck, resetDucks, restoreMusic, type DuckOps, type DuckReading } from "../src/lib/voiceDuck";

let failures = 0;
async function check(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    console.log(`✓ ${name}`);
  } catch (err) {
    failures += 1;
    console.error(`✗ ${name}`);
    console.error(err);
  }
}

function ops(reading: DuckReading, fail: { spotify?: boolean; sonos?: boolean } = {}) {
  const calls: string[] = [];
  const o: DuckOps = {
    read: async () => reading,
    setSpotifyVolume: async percent => { calls.push(`spotify ${percent}`); if (fail.spotify) throw new Error("no"); },
    setSonosVolume: async (roomId, percent) => { calls.push(`sonos ${roomId} ${percent}`); if (fail.sonos) throw new Error("no"); },
  };
  return { o, calls };
}

const spotifyOnly: DuckReading = { spotify: { isPlaying: true, speakerName: "Echo", volume: 60, supportsVolume: true }, sonos: null };

await check("lowers to about a third, and puts it back", async () => {
  resetDucks();
  const { o, calls } = ops(spotifyOnly);
  assert.deepEqual(await duckMusic(1, o, 100_000), { ducked: true, needsPause: false });
  assert.ok(isDucked(1));
  assert.deepEqual(calls, [`spotify ${duckedVolume(60)}`]);
  assert.equal(duckedVolume(60), 21);
  assert.equal(await restoreMusic(1), true);
  assert.deepEqual(calls, ["spotify 21", "spotify 60"]);
  assert.equal(isDucked(1), false);
  assert.equal(await restoreMusic(1), false, "nothing to put back twice");
});

await check("a follow-up keeps it down without lowering it again", async () => {
  resetDucks();
  const { o, calls } = ops(spotifyOnly);
  await duckMusic(1, o, 100_000);
  assert.deepEqual(await duckMusic(1, o, 101_000), { ducked: true, needsPause: false });
  assert.deepEqual(calls, ["spotify 21"]);
  await restoreMusic(1);
});

await check("nothing playing, already quiet, or not settable: left alone", async () => {
  resetDucks();
  assert.deepEqual(planDuck({ spotify: { isPlaying: false, speakerName: null, volume: 80, supportsVolume: true }, sonos: null }), { spotify: null, sonos: [] });
  assert.deepEqual(planDuck({ spotify: { isPlaying: true, speakerName: null, volume: 10, supportsVolume: true }, sonos: null }), { spotify: null, sonos: [] });
  const { o } = ops({ spotify: { isPlaying: true, speakerName: "TV", volume: 50, supportsVolume: false }, sonos: null });
  assert.deepEqual(await duckMusic(2, o, 200_000), { ducked: false, needsPause: true }, "the screen pauses that one instead");
});

await check("Sonos groups first; Spotify on a Sonos room isn't lowered twice", () => {
  const plan = planDuck({
    spotify: { isPlaying: true, speakerName: "Sport Court + 1", volume: 70, supportsVolume: true },
    sonos: {
      rooms: [{ id: "a", name: "Sport Court" }, { id: "b", name: "Kitchen" }, { id: "c", name: "Basement" }],
      groups: [{ roomIds: ["a", "b"], playing: true, volume: 50 }, { roomIds: ["c"], playing: false, volume: 40 }],
    },
  });
  assert.deepEqual(plan.sonos, [{ roomId: "a", from: 50, to: duckedVolume(50) }]);
  assert.equal(plan.spotify, null);
});

await check("at most one new duck every few seconds", async () => {
  resetDucks();
  const { o, calls } = ops(spotifyOnly);
  await duckMusic(3, o, 300_000);
  await restoreMusic(3);
  assert.deepEqual(await duckMusic(3, o, 300_000 + DUCK_EVERY_MS - 1), { ducked: false, needsPause: false });
  assert.equal(calls.length, 2);
});

await check("a speaker that refuses isn't 'put back' later", async () => {
  resetDucks();
  const { o, calls } = ops(spotifyOnly, { spotify: true });
  assert.deepEqual(await duckMusic(4, o, 400_000), { ducked: false, needsPause: false });
  assert.equal(isDucked(4), false);
  assert.equal(await restoreMusic(4), false);
  assert.deepEqual(calls, ["spotify 21"]);
});

await check("restore leaves alone what someone changed meanwhile", () => {
  const duck = { spotify: { from: 60, to: 21, speaker: "echo" }, sonos: [{ roomId: "k", from: 80, to: 28 }, { roomId: "b", from: 50, to: 18 }] };
  const now: DuckReading = {
    spotify: { isPlaying: true, speakerName: "Echo", volume: 21, supportsVolume: true },
    sonos: { rooms: [{ id: "k", name: "Kitchen" }, { id: "b", name: "Basement" }], groups: [{ roomIds: ["k"], playing: true, volume: 28 }, { roomIds: ["b"], playing: true, volume: 10 }] },
  };
  const plan = planRestore(duck, now);
  assert.deepEqual(plan.sonos.map(item => item.roomId), ["k"], "basement was turned down by hand");
  assert.ok(plan.spotify);
  assert.equal(planRestore(duck, { ...now, spotify: { ...now.spotify!, speakerName: "Phone" } }).spotify, null, "music moved to another speaker");
  assert.equal(planRestore(duck, { ...now, spotify: { ...now.spotify!, volume: 60 } }).spotify?.from, 60, "a cache still showing the old level is fine");
  assert.equal(planRestore(duck, null).sonos.length, 2, "couldn't read: put back as it was");
});

await check("follow-ups can't keep it down past the hard limit", async () => {
  resetDucks();
  const { o } = ops(spotifyOnly);
  await duckMusic(1, o, 0);
  assert.deepEqual(await duckMusic(1, o, DUCK_HARD_MAX_MS - 1_000), { ducked: true, needsPause: false });
  resetDucks();
});

await check("a volume set by hand forgets the duck", async () => {
  resetDucks();
  const { o, calls } = ops(spotifyOnly);
  await duckMusic(1, o, 500_000);
  forgetDuck(1);
  assert.equal(await restoreMusic(1), false);
  assert.deepEqual(calls, ["spotify 21"]);
});

await check("a volume set by hand in some rooms (the gym screen's) forgets only what was lowered there", async () => {
  const rooms = [{ id: "k", name: "Kitchen" }, { id: "s", name: "Sport Court" }, { id: "s2", name: "Sport Court 2" }];
  const gymRooms = ["s2", "s"];
  const gymNames = ["Sport Court 2", "Sport Court"];
  // Both playing: voice lowers both; the gym's own volume leaves the kitchen's to come back.
  resetDucks();
  const both = ops({ spotify: null, sonos: { rooms, groups: [{ roomIds: ["k"], playing: true, volume: 60 }, { roomIds: ["s", "s2"], playing: true, volume: 40 }] } });
  await duckMusic(1, both.o, 700_000);
  assert.deepEqual([...both.calls].sort(), [`sonos k ${duckedVolume(60)}`, `sonos s ${duckedVolume(40)}`]);
  forgetDuckIn(1, gymRooms, gymNames);
  assert.ok(isDucked(1), "the kitchen's music is still lowered");
  assert.equal(await restoreMusic(1), true);
  assert.deepEqual(both.calls.slice(2), ["sonos k 60"], "the kitchen comes back; the gym keeps what was set there");
  // Only the kitchen playing: nothing of the gym's was lowered, so the duck stays whole.
  resetDucks();
  const kitchen = ops({ spotify: null, sonos: { rooms, groups: [{ roomIds: ["k"], playing: true, volume: 60 }, { roomIds: ["s", "s2"], playing: false, volume: 40 }] } });
  await duckMusic(1, kitchen.o, 800_000);
  forgetDuckIn(1, gymRooms, gymNames);
  assert.ok(isDucked(1));
  await restoreMusic(1);
  assert.deepEqual(kitchen.calls, [`sonos k ${duckedVolume(60)}`, "sonos k 60"]);
  // A gym room grouped with the kitchen by hand: that group's volume was set at the gym, so it's theirs now.
  resetDucks();
  const grouped = ops({ spotify: null, sonos: { rooms, groups: [{ roomIds: ["k", "s"], playing: true, volume: 60 }] } });
  await duckMusic(1, grouped.o, 900_000);
  forgetDuckIn(1, gymRooms, gymNames);
  assert.equal(isDucked(1), false);
  assert.equal(await restoreMusic(1), false);
  // Spotify on the gym's speaker ("Sport Court + 1"): forgotten; Spotify on a speaker elsewhere: not.
  resetDucks();
  await duckMusic(1, ops({ spotify: { isPlaying: true, speakerName: "Sport Court + 1", volume: 50, supportsVolume: true }, sonos: null }).o, 1_000_000);
  forgetDuckIn(1, gymRooms, gymNames);
  assert.equal(isDucked(1), false);
  resetDucks();
  await duckMusic(1, ops(spotifyOnly).o, 1_100_000);
  forgetDuckIn(1, gymRooms, gymNames);
  assert.ok(isDucked(1), "the Echo's music still comes back");
  resetDucks();
});

await check("a restore that fails is tried once more", async () => {
  resetDucks();
  const { o } = ops(spotifyOnly, { spotify: true });
  // Lowering fails too, so set up a duck that lowered fine, then fails to restore.
  const good = ops(spotifyOnly);
  await duckMusic(1, good.o, 600_000);
  good.o.setSpotifyVolume = o.setSpotifyVolume;
  await restoreMusic(1);
  assert.ok(isDucked(1), "kept for one more try");
  resetDucks();
});

resetDucks();
if (failures > 0) {
  console.error(`\n${failures} voice duck check(s) failed.`);
  process.exit(1);
}
console.log("voice duck tests passed");
