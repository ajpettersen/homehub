import { Router, type Request, type Response } from "express";
import { WALL_SCREEN } from "../lib/householdActivity";
import { getKioskScope, requireKioskPairing } from "../lib/kioskAccess";
import type { WallVacuumAction } from "../lib/kioskVacuum";
import { readVacuumsForWall, runWallVacuumCommand, takeWallVacuumCommand, type VacuumCommandProblem } from "../lib/vacuums";

// The kitchen wall screen's vacuum pop-up (owner's yes, 2026-12-24): what a
// vacuum that's going is doing, and Pause, Resume and Send home. Home screens
// only (requireKioskPairing: never the gym screen). Starting a clean stays
// voice and the signed-in app; there is no route for it here.
//
// - GET answers only vacuums that are going, in the pop-up's fields
//   (lib/kioskVacuum.ts): never Roborock's ids, the map, the room list, error
//   codes or the account, and nothing at all when Roborock isn't connected.
//   It reads lib/vacuums.ts's shared cache (status only, every 5 minutes while
//   idle, 45 s while a vacuum is going), so the screen asking never reaches
//   Roborock more often than that.
// - The buttons share the wall screen's allowance with voice (4 a minute, 20 a
//   day per household), work only when the reading says that's what the
//   vacuum can do now, and each is an adults-only Activity item ("Wall screen
//   paused the vacuum"). Night hours don't matter: these always work, as by voice.
//
// Logs: the action, an outcome code and milliseconds. Never a vacuum's name,
// key or rooms.

const router = Router();

/** lib/vacuums.ts vacuumKey: 22 base64url characters. */
const KEY = /^[A-Za-z0-9_-]{22}$/;

const MESSAGE: Partial<Record<VacuumCommandProblem, string>> = {
  not_now: "The vacuum can't do that right now.",
  not_paused: "The vacuum isn't paused right now.",
  vacuum_refused: "The vacuum can't do that right now.",
  no_answer: "The vacuum isn't answering. It may be off or out of Wi-Fi.",
  not_connected: "The vacuum isn't available right now.",
  reconnect: "The vacuum isn't available right now.",
};
const FALLBACK = "Roborock isn't answering right now. Try again in a little while.";
/** The wall screen's own allowance (Roborock slowing HomeHub down is FALLBACK). */
const LIMIT = "That's a lot of vacuum taps. Try again later, or use the HomeHub app.";

function statusFor(problem: VacuumCommandProblem): number {
  if (problem === "not_now" || problem === "not_paused" || problem === "not_connected" || problem === "reconnect") return 409;
  return 502;
}

router.get("/kiosk/vacuum", requireKioskPairing, async (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  try {
    const scope = getKioskScope(res);
    res.json(await readVacuumsForWall(scope.householdId));
  } catch (err) {
    // Before migration 0139, or the database hiccuped: no pop-up, never a broken screen.
    req.log.warn({ reason: err instanceof Error ? err.name : "unknown" }, "Kiosk vacuum failed");
    res.json({ vacuums: [] });
  }
});

async function command(req: Request, res: Response, action: WallVacuumAction): Promise<void> {
  res.setHeader("Cache-Control", "no-store");
  const scope = getKioskScope(res);
  const key = typeof req.params.key === "string" && KEY.test(req.params.key) ? req.params.key : null;
  if (!key) {
    res.status(400).json({ ok: false, error: "That isn't one of the household's vacuums." });
    return;
  }
  const started = Date.now();
  try {
    // The wall screen's allowance, shared with voice, is taken there once the tap is one the vacuum can do now,
    // before anything reaches Roborock.
    const result = await runWallVacuumCommand(scope.householdId, key, action, WALL_SCREEN, () => takeWallVacuumCommand(scope.householdId));
    req.log.info({ action, outcome: result.ok ? "ok" : result.problem, ms: Date.now() - started }, "Wall screen vacuum command");
    if (result.ok) {
      res.json({ ok: true });
      return;
    }
    if (result.problem === "wall_limited") {
      res.status(429).json({ ok: false, error: LIMIT });
      return;
    }
    res.status(statusFor(result.problem)).json({ ok: false, error: MESSAGE[result.problem] ?? FALLBACK });
  } catch (err) {
    req.log.warn({ action, reason: err instanceof Error ? err.name : "unknown" }, "Wall screen vacuum command failed");
    res.status(502).json({ ok: false, error: FALLBACK });
  }
}

router.post("/kiosk/vacuum/:key/pause", requireKioskPairing, (req, res) => command(req, res, "pause"));
router.post("/kiosk/vacuum/:key/resume", requireKioskPairing, (req, res) => command(req, res, "resume"));
router.post("/kiosk/vacuum/:key/home", requireKioskPairing, (req, res) => command(req, res, "home"));

export default router;
