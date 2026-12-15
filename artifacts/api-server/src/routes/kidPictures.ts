import { Router } from "express";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { choresTable, db, rewardsTable } from "@workspace/db";
import { requireApprovedLinkedAdult } from "../middlewares/requireApprovedHousehold";
import {
  PicturesNeedMigration, TooManyPictureChoices, guessPicture, isPictureIcon, loadPictureChoices, pictureTitleKey, setPictureChoice, type PictureKind,
} from "../lib/kidPictures";

// Chore and reward pictures for the wall screen (Kids → Routines → Chore &
// reward pictures, lib/kidPictures.ts). Parents only. A pick is stored by
// title, so it covers every chore with that title.
const router = Router();

/** Titles shown at most (the screen shows at most 60 chores and 50 rewards). */
const MAX_TITLES = 120;

router.get("/kid-pictures", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const [chores, rewards, choices] = await Promise.all([
      scope.propertyIds.length === 0 ? [] : db.select({ title: choresTable.title }).from(choresTable).where(and(
        inArray(choresTable.propertyId, scope.propertyIds),
        // A grabbed copy has the posting's title, so the posting already lists it.
        isNull(choresTable.grabbedFromId),
      )).limit(1000),
      db.select({ title: rewardsTable.title }).from(rewardsTable).where(eq(rewardsTable.householdId, scope.householdId)).limit(200),
      loadPictureChoices(db, scope.householdId),
    ]);
    const items: Array<{ kind: PictureKind; title: string; icon: string; guess: string; chosen: boolean }> = [];
    const seen = new Set<string>();
    const add = (kind: PictureKind, title: string) => {
      const key = `${kind}:${pictureTitleKey(title)}`;
      if (!pictureTitleKey(title) || seen.has(key) || items.length >= MAX_TITLES) return;
      seen.add(key);
      const guess = guessPicture(kind, title);
      const chosen = choices.get(key);
      items.push({ kind, title, icon: chosen ?? guess, guess, chosen: !!chosen });
    };
    for (const { title } of chores) add("chore", title);
    for (const { title } of rewards) add("reward", title);
    items.sort((a, b) => a.kind.localeCompare(b.kind) || a.title.localeCompare(b.title));
    res.json({ items });
  } catch (err) {
    req.log.error({ err: { name: (err as Error)?.name, code: (err as { code?: unknown })?.code } }, "Failed to list chore pictures");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.put("/kid-pictures", async (req, res) => {
  try {
    const scope = requireApprovedLinkedAdult(res);
    if (!scope) return;
    const body = (req.body ?? {}) as { kind?: unknown; title?: unknown; icon?: unknown };
    const kind = body.kind === "chore" || body.kind === "reward" ? body.kind : null;
    const title = typeof body.title === "string" ? body.title : "";
    const key = pictureTitleKey(title);
    if (!kind || !key || title.length > 200 || (body.icon !== null && !isPictureIcon(body.icon))) {
      res.status(400).json({ error: "Pick a chore or reward and one of the pictures." });
      return;
    }
    await setPictureChoice(db, scope.householdId, kind, title, body.icon === null ? null : body.icon as Parameters<typeof setPictureChoice>[4]);
    res.json({ ok: true, icon: body.icon ?? guessPicture(kind, title) });
  } catch (err) {
    if (err instanceof TooManyPictureChoices) {
      res.status(409).json({ error: "That's a lot of pictures. Reset a few you no longer need first." });
      return;
    }
    if (err instanceof PicturesNeedMigration) {
      res.status(503).json({ error: "Picking pictures isn't switched on yet. The guessed pictures still show." });
      return;
    }
    req.log.error({ err: { name: (err as Error)?.name, code: (err as { code?: unknown })?.code } }, "Failed to save a chore picture");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
