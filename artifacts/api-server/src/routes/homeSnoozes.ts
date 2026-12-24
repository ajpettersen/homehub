/**
 * Home → "For you": "Not today" on a "Needs a look" item (lib/homeSnoozes.ts,
 * migration 0123). Signed-in family accounts only (mounted after
 * requireApprovedHousehold), never under /api/kiosk, and only ever about the
 * person asking: it hides an item from their own Home until the end of their
 * day, nothing more. Keys come from a fixed shape, so nothing anyone types is
 * stored. Before 0123 is applied GET answers `canSnooze: false` and the
 * writes answer 503, and Home simply doesn't offer it.
 *
 * It also holds what a person read of Home's own rows (overdue maintenance,
 * a home due for its check; owner, 2026-12-24: read things go to the
 * Archive): `read: true` hides the row until its next daily come-back on
 * their clock (lib/comeBackRules.ts), when it's back as new if it still is.
 */
import { Router, type Response } from "express";
import { and, desc, eq, gt, inArray, lte, ne } from "drizzle-orm";
import { db, homeItemSnoozesTable } from "@workspace/db";
import { getApprovedHouseholdScope } from "../middlewares/requireApprovedHousehold";
import { isMissingTable } from "../lib/dbErrors";
import { MAX_SNOOZES, isReadableHomeRow, isSnoozeKey, snoozeUntil } from "../lib/homeSnoozes";
import { comeBackZone, nextDailyComeBack } from "../lib/comeBackRules";
import { prefsOrDefaults, validTimezone } from "../lib/parentAlertRules";
import { readParentAlertPrefs } from "../lib/parentAlerts";
import { householdZones } from "../lib/householdClock";

const router = Router();
type Scope = ReturnType<typeof getApprovedHouseholdScope>;

function familyOnly(res: Response): Scope | null {
  const scope = getApprovedHouseholdScope(res);
  if (scope.role !== "family") {
    res.status(403).json({ error: "Family account required" });
    return null;
  }
  return scope;
}

const mine = (scope: Scope) => and(
  eq(homeItemSnoozesTable.householdId, scope.householdId),
  eq(homeItemSnoozesTable.clerkId, scope.clerkId),
);

/** What this person has hidden right now: `[{ key, until }]`. */
router.get("/home/snoozes", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    res.set("Cache-Control", "no-store");
    if (scope.role !== "family") {
      res.json({ snoozed: [], canSnooze: false });
      return;
    }
    const rows = await db.select({ key: homeItemSnoozesTable.itemKey, until: homeItemSnoozesTable.hiddenUntil })
      .from(homeItemSnoozesTable)
      .where(and(mine(scope), gt(homeItemSnoozesTable.hiddenUntil, new Date())))
      .limit(MAX_SNOOZES)
      .catch(err => { if (isMissingTable(err)) return null; throw err; });
    res.json({
      snoozed: (rows ?? []).filter(row => isSnoozeKey(row.key)).map(row => ({ key: row.key, until: row.until.toISOString() })),
      canSnooze: rows !== null,
    });
  } catch (err) {
    req.log.error({ err: { name: (err as Error)?.name } }, "Failed to read Home snoozes");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** When a read of one of Home's own rows ends: its next daily come-back on this person's clock. */
async function readUntil(scope: Scope, timezone: unknown): Promise<Date | null> {
  const browser = typeof timezone === "string" && validTimezone(timezone) ? timezone : null;
  const memberId = scope.linkedFamilyMemberId ?? null;
  const [prefs, zones] = await Promise.all([
    memberId === null ? Promise.resolve(prefsOrDefaults(null)) : readParentAlertPrefs(scope.householdId, memberId).then(found => found.prefs),
    householdZones([scope.householdId]),
  ]);
  const zone = comeBackZone(prefs, zones.get(scope.householdId), browser);
  return zone ? snoozeUntil(new Date(nextDailyComeBack(Date.now(), prefs, zone)).toISOString()) : null;
}

/**
 * Hide one item until `until` (the screen's next local midnight, at most 36
 * hours away), or with `read: true` until its next daily come-back.
 */
router.post("/home/snoozes", async (req, res) => {
  try {
    const scope = familyOnly(res);
    if (!scope) return;
    const body = (req.body ?? {}) as { key?: unknown; until?: unknown; read?: unknown; timezone?: unknown };
    const until = body.read === true ? await readUntil(scope, body.timezone) : snoozeUntil(body.until);
    if (!isSnoozeKey(body.key) || !until || (body.read === true && !isReadableHomeRow(body.key))) {
      res.status(400).json({ error: "Bad item or time" });
      return;
    }
    const key = body.key;
    await db.transaction(async tx => {
      // Tidy as we go: expired rows, then anything over the cap (oldest end first).
      await tx.delete(homeItemSnoozesTable).where(and(mine(scope), lte(homeItemSnoozesTable.hiddenUntil, new Date())));
      await tx.insert(homeItemSnoozesTable)
        .values({ householdId: scope.householdId, clerkId: scope.clerkId, itemKey: key, hiddenUntil: until })
        .onConflictDoUpdate({
          target: [homeItemSnoozesTable.householdId, homeItemSnoozesTable.clerkId, homeItemSnoozesTable.itemKey],
          set: { hiddenUntil: until },
        });
      // Over the cap: the ones ending soonest go (never the one just hidden).
      const extra = await tx.select({ key: homeItemSnoozesTable.itemKey }).from(homeItemSnoozesTable)
        .where(and(mine(scope), ne(homeItemSnoozesTable.itemKey, key)))
        .orderBy(desc(homeItemSnoozesTable.hiddenUntil)).offset(MAX_SNOOZES - 1);
      if (extra.length > 0) {
        await tx.delete(homeItemSnoozesTable).where(and(mine(scope), inArray(homeItemSnoozesTable.itemKey, extra.map(row => row.key))));
      }
    });
    res.status(204).end();
  } catch (err) {
    if (isMissingTable(err)) { res.status(503).json({ error: "not_ready" }); return; }
    req.log.error({ err: { name: (err as Error)?.name } }, "Failed to hide a Home item");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** Undo "Not today": the item is back on this person's Home. */
router.delete("/home/snoozes/:key", async (req, res) => {
  try {
    const scope = familyOnly(res);
    if (!scope) return;
    if (!isSnoozeKey(req.params.key)) { res.status(404).json({ error: "Not found" }); return; }
    await db.delete(homeItemSnoozesTable).where(and(mine(scope), eq(homeItemSnoozesTable.itemKey, req.params.key)));
    res.status(204).end();
  } catch (err) {
    if (isMissingTable(err)) { res.status(204).end(); return; }
    req.log.error({ err: { name: (err as Error)?.name } }, "Failed to bring back a Home item");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
