import { Router } from "express";
import { lastSonosPlace, rememberSonosPlace } from "../lib/lastSonosPlace";
import { forgetDuck } from "../lib/voiceDuck";
import { getKioskScope, requireKioskPairing } from "../lib/kioskAccess";
import { SONOS_FAVORITE_ID, SonosError, sonosConfig, sonosProblemMessage } from "../lib/sonosClient";
import { parsePlaceRooms } from "../lib/kioskMusic";
import { sonosTokenStore } from "../lib/sonosConnection";
import { getSonosFavorites, getSonosState, keepRoomsReady, parseSonosCommand, playSonosFavorite, runSonosCommand } from "../lib/kioskSonos";
import { spotifyConfig } from "../lib/spotifyClient";
import { relayRooms } from "../lib/sonosRelay";
import { playIn } from "../lib/playInRooms";
import { getAllowExplicit } from "../lib/kioskMusicSettings";
import { spotifyTokenStore } from "../lib/spotifyConnection";

// Rooms: the wall screen as a remote for the household's Sonos speakers. It
// sees which rooms play together and what, and can play/pause/skip, change a
// group's volume, add or remove a room, play everywhere, move the music, and
// start the household's Spotify on a room. Nothing that changes the account.
// Mounted before requireApprovedHousehold: the screen is paired, not signed
// in. Sonos problems answer 200 with a `problem`, so they never affect the
// rest of the wall screen and don't fill the console while it polls.

const router = Router();

router.get("/kiosk/sonos", requireKioskPairing, async (req, res) => {
  const scope = getKioskScope(res);
  const config = sonosConfig();
  if (!config) {
    res.json({ problem: "not_set_up", message: "Sonos isn't set up for this screen yet.", rooms: [], groups: [] });
    return;
  }
  const { error, ...state } = await getSonosState(scope.householdId, config, sonosTokenStore, { poll: true });
  if (error?.problem === "unavailable") req.log.warn({ err: error.message }, "Sonos unavailable for the wall screen");
  // What the rooms can play without Spotify (cached half an hour); an empty list if Sonos won't say.
  const favorites = error ? [] : await getSonosFavorites(scope.householdId, config, sonosTokenStore).catch(() => []);
  // Quietly keeps the last room HomeHub played in visible to Spotify, so the next play there is quick
  // (lib/kioskSonos.ts keepRoomsReady: throttled, no sound, never touches music playing anywhere).
  const spotify = spotifyConfig();
  if (!error && spotify) void keepRoomsReady(scope.householdId, config, sonosTokenStore, { config: spotify, store: spotifyTokenStore });
  res.set("Cache-Control", "no-store");
  // lastRoomIds: where Play goes back to after a Pause, the same rule as the server's (lib/musicControl.ts).
  res.json({ problem: error?.problem ?? null, message: error ? sonosProblemMessage(error.problem) : null, ...state, favorites, lastRoomIds: lastSonosPlace(scope.householdId) });
});

// Play one of the household's Sonos Favorites (or Sonos playlists) on these rooms.
router.post("/kiosk/sonos/favorite", requireKioskPairing, async (req, res) => {
  const scope = getKioskScope(res);
  const roomIds = parsePlaceRooms(req.body);
  const kind = req.body?.kind;
  const id = req.body?.id;
  if (!roomIds || (kind !== "favorite" && kind !== "playlist") || typeof id !== "string" || !SONOS_FAVORITE_ID.test(id)) {
    res.status(400).json({ error: "Invalid request" });
    return;
  }
  const config = sonosConfig();
  if (!config) {
    res.json({ ok: false, problem: "not_set_up", error: "Sonos isn't set up for this screen yet." });
    return;
  }
  try {
    await playSonosFavorite(scope.householdId, roomIds, { kind, id }, config, sonosTokenStore);
    res.json({ ok: true });
  } catch (err) {
    const known = err instanceof SonosError ? err.problem : "unavailable";
    if (known === "unavailable") req.log.warn({ err: err instanceof Error ? err.message : err }, "Sonos favorite failed");
    res.json({ ok: false, problem: known, error: sonosProblemMessage(known) });
  }
});

router.post("/kiosk/sonos/:action", requireKioskPairing, async (req, res) => {
  const scope = getKioskScope(res);
  const command = parseSonosCommand(String(req.params.action), req.body);
  if (!command) {
    res.status(400).json({ error: "Invalid request" });
    return;
  }
  const config = sonosConfig();
  if (!config) {
    res.json({ ok: false, problem: "not_set_up", error: "Sonos isn't set up for this screen yet." });
    return;
  }
  const spotify = spotifyConfig();
  // "Start Spotify here" on a room the wall screen app's relay found: the speaker plays it itself, so an idle
  // room needs no Spotify Connect step (lib/playInRooms.ts, the same play as voice and the Music tab).
  if (command.kind === "spotify" && spotify && relayRooms(scope.householdId).some(room => room.uuid === command.roomId)) {
    const played = await playIn({
      householdId: scope.householdId,
      spotify: { config: spotify, store: spotifyTokenStore },
      sonos: { config, store: sonosTokenStore },
      allowExplicit: await getAllowExplicit(scope.householdId),
    }, [command.roomId], { kind: "play", playlistId: null, deviceId: null });
    if (played.ok) res.json({ ok: true });
    else res.json({ ok: false, problem: played.problem, error: played.reply });
    return;
  }
  try {
    await runSonosCommand(scope.householdId, command, config, sonosTokenStore, spotify ? { config: spotify, store: spotifyTokenStore } : null);
    // A volume or regroup by hand: voice mustn't later put its old volume back (only once it worked).
    if (command.kind !== "play" && command.kind !== "pause" && command.kind !== "next") forgetDuck(scope.householdId);
    // Play or pause on a room here: that's where the screen's Play goes back to (lib/lastSonosPlace.ts).
    if (command.kind === "play" || command.kind === "pause") rememberSonosPlace(scope.householdId, [command.roomId]);
    res.json({ ok: true });
  } catch (err) {
    const known = err instanceof SonosError ? err.problem : "unavailable";
    if (known === "unavailable") req.log.warn({ err: err instanceof Error ? err.message : err }, "Sonos command failed");
    else req.log.warn({ action: command.kind, problem: `sonos:${known}` }, "Sonos command failed");
    res.json({ ok: false, problem: known, error: sonosProblemMessage(known) });
  }
});

export default router;
