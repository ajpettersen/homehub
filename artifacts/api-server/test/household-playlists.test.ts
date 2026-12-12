// The household's playlists (Settings → Music → Playlists, lib/householdPlaylists.ts):
// links, spoken names, the merged allow-list, reading a playlist from another
// account, and voice picking them by spoken name and whose they are.
import assert from "node:assert/strict";
import {
  cleanSpokenNames,
  lookupPlaylist,
  mergeHouseholdPlaylists,
  parsePlaylistLink,
  type HouseholdPlaylist,
} from "../src/lib/householdPlaylists";
import { SpotifyError, type SpotifySession } from "../src/lib/spotifyClient";
import { parseVoiceCommand, pickMusic, type VoicePlaylist } from "../src/lib/voiceCommands";

let failures = 0;
async function test(name: string, fn: () => unknown | Promise<unknown>) {
  try {
    await fn();
    console.log(`ok - ${name}`);
  } catch (error) {
    failures += 1;
    console.error(`not ok - ${name}`);
    console.error(error);
  }
}

const ID = "37i9dQZF1DXcBWIGoYBM5M";

await test("links: open.spotify.com in any form, spotify: URIs and bare ids", () => {
  assert.deepEqual(parsePlaylistLink(`https://open.spotify.com/playlist/${ID}?si=abc123`), { id: ID });
  assert.deepEqual(parsePlaylistLink(`open.spotify.com/intl-de/playlist/${ID}`), { id: ID });
  assert.deepEqual(parsePlaylistLink(`https://open.spotify.com/embed/playlist/${ID}`), { id: ID });
  assert.deepEqual(parsePlaylistLink(`https://open.spotify.com/user/emily/playlist/${ID}`), { id: ID });
  assert.deepEqual(parsePlaylistLink(`spotify:playlist:${ID}`), { id: ID });
  assert.deepEqual(parsePlaylistLink(`  ${ID} `), { id: ID });
});

await test("links: short links are explained, anything else refused", () => {
  assert.deepEqual(parsePlaylistLink("https://spotify.link/AbCdEf"), { problem: "short_link" });
  assert.deepEqual(parsePlaylistLink("https://spoti.fi/xyz"), { problem: "short_link" });
  assert.deepEqual(parsePlaylistLink(`https://open.spotify.com/album/${ID}`), { problem: "bad_link" });
  assert.deepEqual(parsePlaylistLink(`https://evil.example/playlist/${ID}`), { problem: "bad_link" });
  assert.deepEqual(parsePlaylistLink(`https://open.spotify.com.evil.example/playlist/${ID}`), { problem: "bad_link" });
  assert.deepEqual(parsePlaylistLink("javascript:alert(1)"), { problem: "bad_link" });
  assert.deepEqual(parsePlaylistLink(42), { problem: "bad_link" });
});

await test("spoken names: plain words, trimmed, no duplicates, at most five", () => {
  assert.deepEqual(cleanSpokenNames(["  Emily's   workout ", "dinner music", "Dinner Music", ""]), ["Emily's workout", "dinner music"]);
  assert.deepEqual(cleanSpokenNames(["Mom’s mix", "rock & roll"]), ["Mom’s mix", "rock & roll"]);
  assert.equal(cleanSpokenNames(["a", "b", "c", "d", "e", "f"]), null);
  assert.equal(cleanSpokenNames(["<script>"]), null);
  assert.equal(cleanSpokenNames(["https://x.test"]), null);
  assert.equal(cleanSpokenNames(["x".repeat(41)]), null);
  assert.equal(cleanSpokenNames("dinner"), null);
});

const row = (playlistId: string, change: Partial<HouseholdPlaylist> = {}): HouseholdPlaylist => ({
  playlistId, added: true, name: `Row ${playlistId}`, imageUrl: null, trackCount: 10, ownerName: "Emily", songsVisible: false,
  forFamily: false, spokenNames: [], position: 0, ...change,
});

await test("the allow-list: saved order first, added ones kept, an own playlist that left the account dropped", () => {
  const own = [{ id: "own1", name: "Dinner", imageUrl: null, trackCount: 5 }, { id: "own2", name: "Chill", imageUrl: null, trackCount: 7 }, { id: "own3", name: "Old", imageUrl: null, trackCount: 1 }];
  const rows = [
    row("emily1", { name: "Workout", spokenNames: ["Emily's workout"] }),
    row("own2", { added: false, spokenNames: ["chill music"], forFamily: true }),
    row("gone", { added: false }),
  ];
  const merged = mergeHouseholdPlaylists(own, rows, new Map([["emily1", ["Emily"]], ["own1", ["Holden"]]]));
  assert.deepEqual(merged.map(item => item.id), ["emily1", "own2", "own1", "own3"]);
  assert.deepEqual(merged[0], { id: "emily1", name: "Workout", imageUrl: null, trackCount: 10, aliases: ["Emily's workout"], people: ["Emily"] });
  assert.deepEqual(merged[1].people, ["Family"]);
  assert.equal(merged[1].name, "Chill", "the account's own name is used, not the stored copy");
  assert.deepEqual(merged[2].people, ["Holden"]);
});

/** A stub Spotify: `playlists` by id (null = private/gone), `songs` = ids whose songs it shows. */
function stubSession(playlists: Record<string, unknown>, songs: string[]): SpotifySession {
  return {
    async request(_method: string, path: string) {
      const items = /^\/playlists\/(\w+)\/items/.exec(path);
      if (items) {
        if (songs.includes(items[1])) return { items: [], total: 0 };
        throw new SpotifyError("restricted", "Forbidden");
      }
      const one = /^\/playlists\/(\w+)$/.exec(path);
      if (one) {
        if (!playlists[one[1]]) throw new SpotifyError("unavailable", "Resource not found");
        return playlists[one[1]];
      }
      throw new SpotifyError("unavailable", "Spotify said 500");
    },
  } as unknown as SpotifySession;
}

await test("reading a playlist: another account's public one, with or without its songs; a private one is hidden", async () => {
  const session = stubSession({
    [ID]: { id: ID, name: "Emily's Workout", owner: { display_name: "Emily P", id: "emily" }, images: [{ url: "https://i.scdn.co/image/a", width: 300 }], items: { total: 42 } },
    "OwnedOne1234567890abcd": { id: "OwnedOne1234567890abcd", name: "Ours", owner: { display_name: "AJ" }, images: [], tracks: { total: 3 } },
  }, ["OwnedOne1234567890abcd"]);
  assert.deepEqual(await lookupPlaylist(session, ID), {
    playlistId: ID, name: "Emily's Workout", imageUrl: "https://i.scdn.co/image/a", trackCount: 42, ownerName: "Emily P", ownerId: "emily", songsVisible: false,
  });
  const ours = await lookupPlaylist(session, "OwnedOne1234567890abcd");
  assert.equal("problem" in ours ? null : ours.songsVisible, true);
  assert.deepEqual(await lookupPlaylist(session, "Missing00000000000000a"), { problem: "hidden" });
});

await test("reading a playlist: an outage is an error, not 'private'", async () => {
  const session = { async request() { throw new SpotifyError("unavailable", "Spotify said 503"); } } as unknown as SpotifySession;
  await assert.rejects(lookupPlaylist(session, ID), (error: unknown) => error instanceof SpotifyError && error.problem === "unavailable");
});

// ── voice ──
const playlists: VoicePlaylist[] = [
  { id: "ew", name: "Sweat Mix", aliases: ["workout"], people: ["Emily"] },
  { id: "aw", name: "Lifting", aliases: ["workout"], people: ["AJ"] },
  { id: "dn", name: "Sunday Supper", aliases: ["dinner music"], people: ["Family"] },
  { id: "hk", name: "Holden Bangers", people: ["Holden"] },
  { id: "ch", name: "Chill", people: [] },
];
const say = (text: string) => {
  const action = parseVoiceCommand(text, { localTime: "12:00", roomNames: ["Sport Court", "Kitchen"] });
  assert.equal(action.type, "music.playlist", `${text} → ${JSON.stringify(action)}`);
  return pickMusic(action as Extract<typeof action, { type: "music.playlist" }>, playlists);
};

await test("voice: 'play Emily's workout playlist' picks Emily's by spoken name and owner", () => {
  assert.deepEqual(say("play Emily's workout playlist"), { kind: "playlist", id: "ew", name: "Emily's Sweat Mix" });
  assert.deepEqual(say("play AJ's workout playlist in the sport court"), { kind: "playlist", id: "aw", name: "AJ's Lifting" });
});

await test("voice: just 'workout' is two playlists, so it asks which", () => {
  assert.deepEqual(say("play the workout playlist"), { kind: "reply", reply: "Did you mean Emily's Sweat Mix or AJ's Lifting?" });
});

await test("voice: 'play my dinner music' is the family's dinner playlist, not an artist called 'dinner'", () => {
  assert.deepEqual(say("play my dinner music"), { kind: "playlist", id: "dn", name: "Sunday Supper" });
  assert.deepEqual(say("play dinner music"), { kind: "playlist", id: "dn", name: "Sunday Supper" });
});

await test("voice: a person with one playlist plays it; real artists still go to search", () => {
  assert.deepEqual(say("play Holden's playlist"), { kind: "playlist", id: "hk", name: "Holden Bangers" });
  assert.deepEqual(say("play Holden's playlists"), { kind: "playlist", id: "hk", name: "Holden Bangers" });
  assert.deepEqual(pickMusic({ type: "music.playlist", name: "emily's playlists", speaker: null, prefer: null },
    [...playlists, { id: "e2", name: "Bedtime", people: ["Emily"] }]), { kind: "reply", reply: "Which one: Sweat Mix or Bedtime?" });
  assert.equal(say("play taylor swift music").kind, "search");
  assert.equal(say("play the album 1989").kind, "search");
});

await test("voice: names still match as before", () => {
  assert.deepEqual(say("play the chill playlist"), { kind: "playlist", id: "ch", name: "Chill" });
  assert.deepEqual(say("play sweat mix"), { kind: "playlist", id: "ew", name: "Emily's Sweat Mix" });
});

if (failures > 0) {
  console.error(`${failures} test(s) failed`);
  process.exit(1);
}
console.log("all household playlist tests passed");
