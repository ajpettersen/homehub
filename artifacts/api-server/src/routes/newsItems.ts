import { Router, type Response } from "express";
import { and, eq } from "drizzle-orm";
import { db, familyMembersTable } from "@workspace/db";
import { openai } from "@workspace/integrations-openai-ai-server";
import { requireApprovedLinkedAdult } from "../middlewares/requireApprovedHousehold";
import { SHOW_ID_RULE, cleanShowId } from "../lib/gameShowRules";
import { householdZones } from "../lib/householdClock";
import { addMaintenanceDays, dateInMaintenanceTimeZone } from "../lib/maintenanceDates";
import { NEWS_ITEMS_A_DAY, parseNewsItem, sameNewsItem } from "../lib/newsItemRules";
import { NewsItemsNeedMigration, deleteNewsItem, getNewsItem, listNewsItems, putNewsItem } from "../lib/newsItems";
import { MODERATION_MODEL } from "../lib/voiceAi";
import { NEWS_ITEM_WRITE_LIMITS, takeVoiceSlot } from "../lib/voiceLimits";

// News for the wall screen's family news (lib/newsItems.ts): scores, school and
// local news from a parent, or from the owner's assistant through its key,
// which acts as him. The signed-in app only; the paired screen gets today's
// words through routes/kioskNews.ts. Moderated here so a bad one is reported
// now, and again whenever it's spoken. Logs carry an error's name and code
// only, never an item, a name or a source.
const router = Router();

function failed(req: { log: { error: (obj: unknown, msg: string) => void } }, res: Response, err: unknown, what: string) {
  if (err instanceof NewsItemsNeedMigration) {
    res.status(503).json({ error: "News items aren't switched on yet (migration 0160). Try again after HomeHub's next update." });
    return;
  }
  req.log.error({ err: { name: (err as Error)?.name, code: (err as { code?: unknown })?.code } }, what);
  res.status(500).json({ error: "Internal server error" });
}

/** The household's date. With no time zone saved it's UTC's, already tomorrow on an American evening, so a day's grace. */
async function householdToday(householdId: number): Promise<string> {
  const zone = (await householdZones([householdId])).get(householdId) ?? "UTC";
  const today = dateInMaintenanceTimeZone(zone);
  return zone === "UTC" ? addMaintenanceDays(today, -1) : today;
}

async function kidNames(householdId: number): Promise<string[]> {
  const rows = await db.select({ name: familyMembersTable.name }).from(familyMembersTable).where(and(eq(familyMembersTable.householdId, householdId), eq(familyMembersTable.role, "child")));
  return rows.map(row => row.name.trim().split(/\s+/)[0] ?? "").filter(Boolean);
}

/** Sentence numbers (from 1) moderation flags. Throws when it can't answer. */
async function flaggedSentences(text: string[]): Promise<number[]> {
  const answer = await openai.moderations.create({ model: MODERATION_MODEL, input: text }, { timeout: 8_000, maxRetries: 0 });
  if (answer.results?.length !== text.length) throw new Error("Moderation answered for other sentences");
  return answer.results.flatMap((result, i) => (result.flagged === false ? [] : [i + 1]));
}

router.get("/news-items", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    res.json(await listNewsItems(db, scope.householdId));
  } catch (err) {
    failed(req, res, err, "Failed to list news items");
  }
});

router.get("/news-items/:id", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const id = cleanShowId(req.params.id);
    const item = id ? await getNewsItem(db, scope.householdId, id) : null;
    if (!item) {
      res.status(404).json({ error: "No news item has that id." });
      return;
    }
    res.json(item);
  } catch (err) {
    failed(req, res, err, "Failed to read a news item");
  }
});

router.put("/news-items/:id", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const id = cleanShowId(req.params.id);
    if (!id) {
      res.status(400).json({ error: SHOW_ID_RULE });
      return;
    }
    const today = await householdToday(scope.householdId);
    const parsed = parseNewsItem(req.body, await kidNames(scope.householdId), today);
    if (!parsed.ok) {
      res.status(400).json({ error: parsed.error });
      return;
    }
    const before = await getNewsItem(db, scope.householdId, id);
    if (!before || !sameNewsItem(before, parsed.value)) {
      if (!takeVoiceSlot(NEWS_ITEM_WRITE_LIMITS, scope.householdId)) {
        res.status(429).json({ error: "That's a lot of news today. Try again tomorrow." });
        return;
      }
      const flagged = await flaggedSentences(parsed.value.text).catch(() => null);
      if (flagged === null) {
        res.status(503).json({ error: "Couldn't check the words just now, so nothing was saved. Try again in a little while." });
        return;
      }
      if (flagged.length) {
        res.status(422).json({ error: `The word check won't let this be read aloud: sentence ${flagged.join(", ")}. Reword it and send the item again; nothing was saved.` });
        return;
      }
    }
    const result = await putNewsItem(db, scope.householdId, id, parsed.value, today);
    if (result.kind === "tooMany") res.status(409).json({ error: `Up to ${NEWS_ITEMS_A_DAY} items a day. DELETE or replace one.` });
    else res.status(result.created ? 201 : 200).json({ changed: result.changed, ...result.item });
  } catch (err) {
    failed(req, res, err, "Failed to save a news item");
  }
});

router.delete("/news-items/:id", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const id = cleanShowId(req.params.id);
    if (!id || !(await deleteNewsItem(db, scope.householdId, id))) {
      res.status(404).json({ error: "No news item has that id." });
      return;
    }
    res.status(204).end();
  } catch (err) {
    failed(req, res, err, "Failed to delete a news item");
  }
});

export default router;
