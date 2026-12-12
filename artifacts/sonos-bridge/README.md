# HomeHub Sonos bridge (prototype)

This is a prototype, not wired into HomeHub. It is a small program that runs in
the house and starts Spotify on Sonos rooms over the home network. It lets
"play X in the Sport Court" work on an idle room, with no phone and no Spotify
Connect step.

## Why it exists

The cloud can't start Spotify on an idle Sonos room:
- Spotify's Web API only plays on speakers in its device list, and idle Sonos
  rooms drop out of that list.
- The Sonos Control API can't load a Spotify link.

A Sonos speaker on the home network can do it. It accepts a Spotify link
directly (`AddURIToQueue` on port 1400, which is what SoCo and Home Assistant
use) and plays it as whichever Spotify account is added in the Sonos app.
Railway can't reach the house network and a web page can't send these
requests, so this part has to live in the house.

## What's here

- `sonosLan.mjs`: finds the rooms on the network (SSDP), builds the Spotify
  link and its metadata for tracks, albums, playlists, episodes and shows, and
  handles play, pause, next, volume, group and ungroup. No dependencies;
  Node 24.
- `sonosLan.test.mjs`: tests that need no speakers. Run
  `node artifacts/sonos-bridge/sonosLan.test.mjs`.

Checked on the real speakers on 2026-12-12, read-only plus one silent queue
test (nothing played):
- The rooms are Sport Court (a stereo pair) and Sport Court 2, firmware 27.5.
- Adding a Spotify track to Sport Court 2's queue was refused with **UPnP
  800**, meaning Spotify isn't added in the Sonos app or needs signing in
  again. The queue was cleared again.

## Design, if built

1. **Connection.** The bridge opens one outbound WebSocket to
   `wss://<homehub>/api/bridge`. There are no inbound ports.
2. **Token.** It authenticates with a device token that a household admin
   creates in Settings → Wall Screen → Sonos bridge. The token is shown once,
   stored hashed, revocable, and scoped to one household and to the commands
   below only.
3. **Commands.** Only these:
   - `play {rooms, spotifyUri}`
   - `pause`, `resume`, `next`
   - `volume {rooms, percent}`
   - `group {rooms}`

   The bridge only accepts `spotify:` links of the kinds above and room names
   it found itself. It never takes an arbitrary URL, IP address or SOAP body
   from the server.
4. **Status.** It reports back its rooms and their state, plus outcomes as
   counts, never names.
5. **Fallback.** HomeHub's `playIn` uses Spotify Connect when Spotify lists the
   room, and the bridge when it doesn't (or always, for Sonos rooms). If the
   bridge is offline, the play fails with the calm wall-screen line from #61.
6. **Error 800.** It means "Spotify isn't added in the Sonos app".
   Settings → Sonos says so, with the fix steps.
