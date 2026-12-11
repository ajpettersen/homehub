import { Router } from "express";
import { getKioskScope, requireKioskPairing } from "../lib/kioskAccess";
import { SonosError, sonosConfig, sonosProblemMessage } from "../lib/sonosClient";
import { sonosTokenStore } from "../lib/sonosConnection";
import { getSonosState, parseSonosCommand, runSonosCommand } from "../lib/kioskSonos";
import { spotifyConfig } from "../lib/spotifyClient";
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
  const { error, ...state } = await getSonosState(scope.householdId, config, sonosTokenStore);
  if (error?.problem === "unavailable") req.log.warn({ err: error.message }, "Sonos unavailable for the wall screen");
  res.set("Cache-Control", "no-store");
  res.json({ problem: error?.problem ?? null, message: error ? sonosProblemMessage(error.problem) : null, ...state });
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
  try {
    await runSonosCommand(scope.householdId, command, config, sonosTokenStore, spotify ? { config: spotify, store: spotifyTokenStore } : null);
    res.json({ ok: true });
  } catch (err) {
    const known = err instanceof SonosError ? err.problem : "unavailable";
    if (known === "unavailable") req.log.warn({ err: err instanceof Error ? err.message : err }, "Sonos command failed");
    res.json({ ok: false, problem: known, error: sonosProblemMessage(known) });
  }
});

export default router;
