import { Router, type Response } from "express";
import { getApprovedHouseholdScope } from "../middlewares/requireApprovedHousehold";
import { LEARNED_KEEP, LEARNED_PER_DAY, LEARNED_UNUSED_DAYS } from "../lib/voiceLearned";
import { VoiceLearnedNeedsMigration, deleteLearned, forgetAllLearned, learningReady, listLearned } from "../lib/voiceLearnedStore";

// Settings → Voice → What Homie learned: the wordings the wall screen learned
// on its own (lib/voiceLearned.ts), for a household admin to read and delete.
// The same rule as the rest of Settings → Voice (household admins; Harper's
// key acts as the owner). Mounted after requireApprovedHousehold: nothing
// under /api/kiosk lists them, and the wall screen never shows them. Logs
// carry error names only, never the words.

const router = Router();

function requireAdmin(res: Response) {
  const scope = getApprovedHouseholdScope(res);
  if (scope.role !== "family" || !scope.isAdmin) {
    res.status(403).json({ error: "Only a household admin can see what Homie learned." });
    return null;
  }
  return scope;
}

const NOT_READY = { ready: false, phrases: [] } as const;

/** GET /api/household/voice-learned — newest first. `ready: false` before migration 0143 (Settings hides the list). */
router.get("/household/voice-learned", async (req, res) => {
  try {
    const scope = requireAdmin(res);
    if (!scope) return;
    res.setHeader("Cache-Control", "no-store");
    if (!(await learningReady())) {
      res.json(NOT_READY);
      return;
    }
    const phrases = await listLearned(scope.householdId);
    res.json({ ready: true, phrases, limits: { perDay: LEARNED_PER_DAY, kept: LEARNED_KEEP, unusedDays: LEARNED_UNUSED_DAYS } });
  } catch (err) {
    if (err instanceof VoiceLearnedNeedsMigration) {
      res.json(NOT_READY);
      return;
    }
    req.log.error({ errName: (err as Error)?.name, errCode: (err as { code?: string })?.code }, "Failed to list what Homie learned");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** DELETE /api/household/voice-learned/:id — forget one. */
router.delete("/household/voice-learned/:id", async (req, res) => {
  try {
    const scope = requireAdmin(res);
    if (!scope) return;
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: "Pick one to forget." });
      return;
    }
    if (!(await deleteLearned(scope.householdId, id))) {
      res.status(404).json({ error: "That one is already gone." });
      return;
    }
    res.json({ ok: true });
  } catch (err) {
    if (err instanceof VoiceLearnedNeedsMigration) {
      res.status(503).json({ error: "This needs a database update (migration 0143) first." });
      return;
    }
    req.log.error({ errName: (err as Error)?.name, errCode: (err as { code?: string })?.code }, "Failed to forget a learned wording");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** DELETE /api/household/voice-learned — forget everything Homie learned. */
router.delete("/household/voice-learned", async (req, res) => {
  try {
    const scope = requireAdmin(res);
    if (!scope) return;
    res.json({ ok: true, forgotten: await forgetAllLearned(scope.householdId) });
  } catch (err) {
    if (err instanceof VoiceLearnedNeedsMigration) {
      res.status(503).json({ error: "This needs a database update (migration 0143) first." });
      return;
    }
    req.log.error({ errName: (err as Error)?.name, errCode: (err as { code?: string })?.code }, "Failed to forget what Homie learned");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
