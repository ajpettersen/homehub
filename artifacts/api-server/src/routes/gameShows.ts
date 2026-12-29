import { Router, type Response } from "express";
import { db } from "@workspace/db";
import { openai } from "@workspace/integrations-openai-ai-server";
import { requireApprovedLinkedAdult } from "../middlewares/requireApprovedHousehold";
import { gameChantOn } from "../lib/gameChant";
import { GameShowsNeedMigration, SHOWS_AHEAD_MAX, ShowTimeNeedsMigration, deleteGameShow, getGameShow, listGameShows, putGameShow } from "../lib/gameShows";
import { SHOW_ID_RULE, cleanShowId, parseGameShow, sameShow, showSeconds, type GameShow } from "../lib/gameShowRules";
import { householdZones } from "../lib/householdClock";
import { getTickerSettings } from "../lib/kioskTickerSettings";
import { MODERATION_MODEL } from "../lib/voiceAi";
import { GAME_SHOW_WRITE_LIMITS, takeVoiceSlot } from "../lib/voiceLimits";

// Pregame shows for the wall screen's "Hype us up!" button (lib/gameShows.ts):
// parents, and the owner's assistant through its key, which acts as him. Each
// line is checked with moderation here so a bad one is reported now rather
// than skipped at the game; it is moderated again whenever it's spoken. Logs
// carry an error's name and code only, never a team or a line.
const router = Router();

function failed(req: { log: { error: (obj: unknown, msg: string) => void } }, res: Response, err: unknown, what: string) {
  if (err instanceof GameShowsNeedMigration) {
    res.status(503).json({ error: "Pregame shows aren't switched on yet (migration 0159). Try again after HomeHub's next update." });
    return;
  }
  if (err instanceof ShowTimeNeedsMigration) {
    res.status(503).json({ error: "showAt isn't switched on yet (migration 0163), so nothing was saved. Send the show without showAt, or try again after HomeHub's next update." });
    return;
  }
  req.log.error({ err: { name: (err as Error)?.name, code: (err as { code?: unknown })?.code } }, what);
  res.status(500).json({ error: "Internal server error" });
}

const view = (show: GameShow) => ({ ...show, seconds: showSeconds(show.lines) });

/** Line numbers (from 1) moderation flags. Throws when it can't answer. */
async function flaggedLines(lines: string[]): Promise<number[]> {
  const answer = await openai.moderations.create({ model: MODERATION_MODEL, input: lines }, { timeout: 8_000, maxRetries: 0 });
  if (answer.results?.length !== lines.length) throw new Error("Moderation answered for other lines");
  return answer.results.flatMap((result, i) => (result.flagged === false ? [] : [i + 1]));
}

router.get("/game-shows", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    res.json((await listGameShows(db, scope.householdId)).map(view));
  } catch (err) {
    failed(req, res, err, "Failed to list pregame shows");
  }
});

router.get("/game-shows/:id", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const id = cleanShowId(req.params.id);
    const show = id ? await getGameShow(db, scope.householdId, id) : null;
    if (!show) {
      res.status(404).json({ error: "No show has that id." });
      return;
    }
    res.json(view(show));
  } catch (err) {
    failed(req, res, err, "Failed to read a pregame show");
  }
});

router.put("/game-shows/:id", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const id = cleanShowId(req.params.id);
    if (!id) {
      res.status(400).json({ error: SHOW_ID_RULE });
      return;
    }
    const { settings } = await getTickerSettings(scope.householdId);
    if (!gameChantOn(settings)) {
      res.status(409).json({ error: "Games are off on the wall screen: turn on Sports and pick a team in Settings → Wall screen → Verse of the day." });
      return;
    }
    // Only showAt needs the household's clock. "UTC" is what an unset one reads as: not known.
    const zone = (req.body as { showAt?: unknown } | undefined)?.showAt ? (await householdZones([scope.householdId])).get(scope.householdId) : undefined;
    const parsed = parseGameShow(req.body, settings.teams, new Date(), zone && zone !== "UTC" ? zone : null);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    const before = await getGameShow(db, scope.householdId, id);
    if (!before || !sameShow(before, parsed.value)) {
      if (!takeVoiceSlot(GAME_SHOW_WRITE_LIMITS, scope.householdId)) {
        res.status(429).json({ error: "That's a lot of pregame shows today. Try again tomorrow." });
        return;
      }
      const flagged = await flaggedLines(parsed.value.lines.map(line => line.text)).catch(() => null);
      if (flagged === null) {
        res.status(503).json({ error: "Couldn't check the words just now, so nothing was saved. Try again in a little while." });
        return;
      }
      if (flagged.length) {
        res.status(422).json({ error: `The word check won't let these be read aloud: line ${flagged.join(", ")}. Reword and send the show again; nothing was saved.` });
        return;
      }
    }
    const result = await putGameShow(db, scope.householdId, id, parsed.value);
    if (result.kind === "clash") res.status(409).json({ error: `That game already has a show, with id ${result.id}. PUT or DELETE that one.` });
    else if (result.kind === "tooMany") res.status(409).json({ error: `Up to ${SHOWS_AHEAD_MAX} games ahead can have a show.` });
    else res.status(result.created ? 201 : 200).json({ changed: result.changed, ...view(result.show) });
  } catch (err) {
    failed(req, res, err, "Failed to save a pregame show");
  }
});

router.delete("/game-shows/:id", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const id = cleanShowId(req.params.id);
    if (!id || !(await deleteGameShow(db, scope.householdId, id))) {
      res.status(404).json({ error: "No show has that id." });
      return;
    }
    res.status(204).end();
  } catch (err) {
    failed(req, res, err, "Failed to delete a pregame show");
  }
});

export default router;
