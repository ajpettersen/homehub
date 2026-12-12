/**
 * Home → Activity (lib/householdActivity.ts). Signed-in only: mounted after
 * requireApprovedHousehold, and nothing under /api/kiosk reads the feed.
 * Parents see everything; other family accounts (kids, teens, unlinked
 * grown-ups) see only items for everyone; cleaners see nothing.
 */
import { Router } from "express";
import { and, desc, eq, gt, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db, familyMembersTable, householdActivityReadsTable, householdActivityTable, userProfilesTable } from "@workspace/db";
import { getApprovedHouseholdScope, isApprovedLinkedAdultScope } from "../middlewares/requireApprovedHousehold";
import { KEEP_DAYS, activityText, onActivityError, pruneActivity } from "../lib/householdActivity";
import { logger } from "../lib/logger";

onActivityError((what, name) => logger.warn({ err: { name } }, what));

const router = Router();
const FEED_LIMIT = 40;

/** "Holden Pettersen" → "Holden": short enough for a phone row. */
const firstName = (name: string | null) => name?.trim().split(/\s+/)[0] || null;

const actor = alias(familyMembersTable, "activity_actor");
const subject = alias(familyMembersTable, "activity_subject");

router.get("/activity", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    if (scope.role !== "family") {
      res.status(403).json({ error: "Activity is for family accounts" });
      return;
    }
    void pruneActivity(scope.householdId);
    const adult = isApprovedLinkedAdultScope(scope);
    const since = new Date(Date.now() - KEEP_DAYS * 24 * 60 * 60 * 1000);
    const [rows, [read], [me]] = await Promise.all([
      db.select({
        item: householdActivityTable,
        actorName: actor.name,
        actorColor: actor.color,
        subjectName: subject.name,
      }).from(householdActivityTable)
        .leftJoin(actor, and(eq(actor.id, householdActivityTable.actorMemberId), eq(actor.householdId, scope.householdId)))
        .leftJoin(subject, and(eq(subject.id, householdActivityTable.subjectMemberId), eq(subject.householdId, scope.householdId)))
        .where(and(
          eq(householdActivityTable.householdId, scope.householdId),
          // A connection that's still broken stays listed, however old (lib/connectionHealth.ts).
          or(gt(householdActivityTable.updatedAt, since), eq(householdActivityTable.kind, "connection.broken")),
          adult ? undefined : eq(householdActivityTable.audience, "everyone"),
        ))
        .orderBy(desc(householdActivityTable.updatedAt), desc(householdActivityTable.id))
        .limit(FEED_LIMIT),
      db.select({ readAt: householdActivityReadsTable.readAt }).from(householdActivityReadsTable).where(and(
        eq(householdActivityReadsTable.householdId, scope.householdId),
        eq(householdActivityReadsTable.clerkId, scope.clerkId),
      )).limit(1),
      db.select({ memberId: userProfilesTable.linkedFamilyMemberId }).from(userProfilesTable)
        .where(eq(userProfilesTable.clerkId, scope.clerkId)).limit(1),
    ]);
    const readAt = read?.readAt ?? null;
    const myMemberId = me?.memberId ?? null;
    const items = rows.map(({ item, actorName, actorColor, subjectName }) => ({
      id: String(item.id),
      kind: item.kind,
      actorName: firstName(actorName) ?? item.actorLabel ?? "Someone",
      actorColor: actorColor ?? null,
      // Something you did yourself is never "new" to you.
      mine: myMemberId !== null && item.actorMemberId === myMemberId,
      text: activityText({ kind: item.kind, count: item.count, target: item.target, detail: item.detail, subjectName: firstName(subjectName) }),
      link: item.link,
      at: item.updatedAt.toISOString(),
      unread: (readAt === null || item.updatedAt > readAt) && !(myMemberId !== null && item.actorMemberId === myMemberId),
    }));
    res.set("Cache-Control", "no-store");
    res.json({ items, unreadCount: items.filter(item => item.unread).length });
  } catch (err) {
    req.log.error({ err: { name: (err as Error)?.name } }, "Failed to load household activity");
    res.status(500).json({ error: "Internal server error" });
  }
});

/** Mark all read: everything up to now stops showing a dot for this account. */
router.post("/activity/read", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    if (scope.role !== "family") {
      res.status(403).json({ error: "Activity is for family accounts" });
      return;
    }
    await db.insert(householdActivityReadsTable)
      .values({ householdId: scope.householdId, clerkId: scope.clerkId, readAt: new Date() })
      .onConflictDoUpdate({
        target: [householdActivityReadsTable.householdId, householdActivityReadsTable.clerkId],
        set: { readAt: sql`now()` },
      });
    res.json({ ok: true });
  } catch (err) {
    req.log.error({ err: { name: (err as Error)?.name } }, "Failed to mark household activity read");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
