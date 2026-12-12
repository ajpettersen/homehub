// node artifacts/sonos-bridge/sonosLan.test.mjs — no speakers needed.
import assert from "node:assert/strict";
import { parseSpotifyLink, serviceType, spotifyQueueItem } from "./sonosLan.mjs";

assert.equal(serviceType(12), 3079);
assert.equal(serviceType(9), 2311);
assert.deepEqual(parseSpotifyLink("https://open.spotify.com/intl-de/playlist/37i9dQZF1DXcBWIGoYBM5M?si=x"), { kind: "playlist", id: "37i9dQZF1DXcBWIGoYBM5M" });
assert.equal(parseSpotifyLink("spotify:track:bad id"), null);
assert.equal(parseSpotifyLink("javascript:alert(1)"), null);

const track = spotifyQueueItem("spotify:track:4uLU6hMCjMI75M1A2tKUQC", { title: "A & B <x>" });
assert.equal(track.uri, "spotify%3Atrack%3A4uLU6hMCjMI75M1A2tKUQC");
assert.match(track.didl, /<item id="00032020spotify%3Atrack%3A4uLU6hMCjMI75M1A2tKUQC"/);
assert.match(track.didl, /SA_RINCON3079_X_#Svc3079-0-Token/);
assert.match(track.didl, /<dc:title>A &amp; B &lt;x&gt;<\/dc:title>/);

const playlist = spotifyQueueItem("spotify:playlist:37i9dQZF1DXcBWIGoYBM5M", { type: 2311 });
assert.equal(playlist.uri, "x-rincon-cpcontainer:1006206cspotify%3Aplaylist%3A37i9dQZF1DXcBWIGoYBM5M");
assert.match(playlist.didl, /object\.container\.playlistContainer/);
assert.match(playlist.didl, /SA_RINCON2311_X_#Svc2311-0-Token/);
assert.equal(spotifyQueueItem("spotify:album:1DFixLWuPkv3KT3TnV35m3").uri, "x-rincon-cpcontainer:1004206cspotify%3Aalbum%3A1DFixLWuPkv3KT3TnV35m3");
assert.throws(() => spotifyQueueItem("spotify:artist:0OdUWJ0sBjDrqHygGUXeCF"), /can't queue/);
console.log("sonos-lan prototype tests passed");
