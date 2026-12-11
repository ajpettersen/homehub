import { Router } from "express";
import { requireKioskPairing, getKioskScope } from "../lib/kioskAccess";
import { AlexaError, alexaProblemMessage } from "../lib/alexaClient";
import { alexaStore } from "../lib/alexaConnection";
import { admitEchoRequest, getEchoState, phraseFor, runEchoCommand } from "../lib/kioskAlexa";
import { getMusicState, parseMusicCommand, precheckMusicCommand } from "../lib/kioskMusic";
import { getAllowExplicit } from "../lib/kioskMusicSettings";
import { SpotifyError, problemMessage, spotifyConfig, spotifySession } from "../lib/spotifyClient";
import { spotifyTokenStore } from "../lib/spotifyConnection";

// The wall screen's Echos (Alexa): their names, and playing a Spotify
// playlist or search result on them. Mounted before requireApprovedHousehold,
// paired screens only. The screen never sees an Amazon token; the server picks
// the words Alexa is asked for from Spotify itself, so the screen can't send
// Alexa anything but "play <this Spotify music>".

const router = Router();

router.get("/kiosk/alexa", requireKioskPairing, async (req, res) => {
  const scope = getKioskScope(res);
  const state = await getEchoState(scope.householdId, alexaStore).catch(() => ({ echos: [], error: "unavailable" as const }));
  res.set("Cache-Control", "no-store");
  res.json({
    available: state.echos.length > 0,
    problem: state.error === "not_connected" ? null : state.error,
    message: state.error && state.error !== "not_connected" ? alexaProblemMessage(state.error) : null,
    echos: state.echos.map(echo => ({ id: echo.serial, name: echo.name, group: echo.group })),
  });
});

const ECHO_ID = /^[A-Za-z0-9]{6,40}$/;

/** The words for a Spotify item, from Spotify (never from the screen). */
async function itemWords(householdId: number, type: string, id: string): Promise<{ type: "track" | "album" | "artist" | "playlist"; name: string; subtitle: string }> {
  const config = spotifyConfig()!;
  const path = type === "track" ? `/tracks/${id}` : type === "album" ? `/albums/${id}` : type === "artist" ? `/artists/${id}` : `/playlists/${id}?fields=name,owner(display_name)`;
  const body = await spotifySession(householdId, config, spotifyTokenStore).request("GET", path) as Record<string, unknown> | null;
  const name = typeof body?.name === "string" ? body.name.slice(0, 100) : "";
  const artists = Array.isArray(body?.artists) ? body.artists.map(a => (a as { name?: unknown } | null)?.name).filter((n): n is string => typeof n === "string") : [];
  if (!name) throw new SpotifyError("not_found", "Unknown item");
  return { type: type as "track", name, subtitle: artists.join(", ") };
}

router.post("/kiosk/alexa/:action", requireKioskPairing, async (req, res) => {
  const scope = getKioskScope(res);
  const action = req.params.action;
  const ids = Array.isArray(req.body?.echoIds) ? req.body.echoIds : null;
  const command = action === "play" || action === "play-item" ? parseMusicCommand(action, req.body) : null;
  if (!command || (command.kind !== "play" && command.kind !== "play_item") || command.deviceId
    || !ids || ids.length === 0 || ids.length > 10 || !ids.every((id: unknown) => typeof id === "string" && ECHO_ID.test(id))) {
    res.status(400).json({ error: "Invalid request" });
    return;
  }
  const config = spotifyConfig();
  if (!config) {
    res.json({ ok: false, problem: "not_set_up", error: "Spotify isn't set up for this screen yet." });
    return;
  }
  try {
    // Known Echos and a free command slot first, so nothing is looked up on Spotify for a bad request.
    await admitEchoRequest(scope.householdId, ids, alexaStore);
    // The same checks as playing on Spotify itself: the command limit and the explicit setting.
    const allowExplicit = await getAllowExplicit(scope.householdId);
    await precheckMusicCommand(scope.householdId, command, config, spotifyTokenStore, allowExplicit);
    let phrase: string;
    if (command.kind === "play") {
      const playlist = (await getMusicState(scope.householdId, config, spotifyTokenStore)).playlists.find(item => item.id === command.playlistId);
      if (!playlist) {
        res.status(400).json({ error: "Pick one of the household's playlists." });
        return;
      }
      phrase = `the playlist ${playlist.name}`;
    } else {
      phrase = phraseFor(await itemWords(scope.householdId, command.item.type, command.item.id));
    }
    const done = await runEchoCommand(scope.householdId, ids, { kind: "play_phrase", phrase }, alexaStore);
    res.json({ ok: true, inSync: done.inSync });
  } catch (err) {
    if (err instanceof SpotifyError) {
      res.json({ ok: false, problem: err.problem, error: problemMessage(err.problem) });
      return;
    }
    const problem = err instanceof AlexaError ? err.problem : "unavailable";
    // Only the problem's name: Amazon's errors can echo back request details.
    if (problem === "unavailable") req.log.warn({ problem }, "Alexa play failed");
    res.json({ ok: false, problem, error: alexaProblemMessage(problem) });
  }
});

export default router;
