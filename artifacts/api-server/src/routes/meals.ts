import { recordForAccount } from "../lib/householdActivity";
import { Router } from "express";
import { db } from "@workspace/db";
import { mealPlansTable, mealRatingsTable, familyMembersTable } from "@workspace/db";
import { CreateMealPlanEntryBody, UpsertMealPlanEntriesBody } from "@workspace/api-zod";
import { eq, and, inArray } from "drizzle-orm";
import { getApprovedHouseholdScope } from "../middlewares/requireApprovedHousehold";
import { extractAndSaveMealMemories } from "../lib/mealMemory";
import { MEAL_TYPE_ORDER, upsertMealPlanSlot } from "../lib/mealPlanSlots";

const router = Router();

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** Home → Activity: changes to the same week's plan within half an hour become one item. */
async function recordMealChange(scope: { householdId: number; clerkId: string }, entry: any, count = 1) {
  if (!entry) return;
  await recordForAccount(scope, {
    kind: "meal.planned",
    count,
    target: count === 1 ? entry.meal : null,
    detail: count === 1 ? `${DAY_NAMES[entry.dayOfWeek] ?? ""} ${entry.mealType}`.trim() : null,
    groupKey: `week:${entry.weekStart}`,
  });
}

function entryToJson(e: any) {
  return {
    id: String(e.id),
    weekStart: e.weekStart,
    dayOfWeek: e.dayOfWeek,
    mealType: e.mealType,
    meal: e.meal,
    notes: e.notes ?? null,
    rating: e.rating ?? null,
    propertyId: String(e.propertyId),
  };
}

function ratingToJson(r: any) {
  return {
    id: String(r.id),
    mealPlanId: String(r.mealPlanId),
    memberId: String(r.memberId),
    rating: r.rating,
    createdAt: r.createdAt,
  };
}

router.get("/meal-plans", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    if (scope.propertyIds.length === 0) {
      res.json([]);
      return;
    }

    const { weekStart } = req.query;
    const conditions = [inArray(mealPlansTable.propertyId, scope.propertyIds)];
    if (weekStart) {
      conditions.push(eq(mealPlansTable.weekStart, String(weekStart)));
    }
    const entries = await db
      .select()
      .from(mealPlansTable)
      .where(and(...conditions))
      .orderBy(mealPlansTable.dayOfWeek, MEAL_TYPE_ORDER);
    res.json(entries.map(entryToJson));
  } catch (err) {
    req.log.error({ err }, "Failed to get meal plans");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/meal-plans", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    const parsed = CreateMealPlanEntryBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid meal plan entry" });
      return;
    }
    const propertyIdNum = Number(parsed.data.propertyId);
    if (isNaN(propertyIdNum)) {
      res.status(400).json({ error: "Invalid propertyId" });
      return;
    }
    if (!scope.propertyIds.includes(propertyIdNum)) {
      res.status(403).json({ error: "Property not authorized" });
      return;
    }
    const entry = await db.transaction((tx) =>
      upsertMealPlanSlot(tx, parsed.data, propertyIdNum),
    );
    if (parsed.data.rating === "love" || parsed.data.rating === "skip") {
      await extractAndSaveMealMemories(scope.householdId, Number(entry.id));
    }
    await recordMealChange(scope, entry);
    res.status(201).json(entryToJson(entry));
  } catch (err) {
    req.log.error({ err }, "Failed to create meal plan entry");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/meal-plans/bulk-upsert", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    const parsed = UpsertMealPlanEntriesBody.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Invalid meal plan entries" });
      return;
    }
    const inputs = parsed.data.items.map((item) => ({
      item,
      propertyId: Number(item.propertyId),
    }));
    if (inputs.some(({ propertyId }) =>
      !Number.isInteger(propertyId) || !scope.propertyIds.includes(propertyId)
    )) {
      res.status(403).json({ error: "Property not authorized" });
      return;
    }
    inputs.sort((a, b) => {
      const aKey =
        `${a.propertyId}:${String(a.item.weekStart)}:${a.item.dayOfWeek}:${a.item.mealType}`;
      const bKey =
        `${b.propertyId}:${String(b.item.weekStart)}:${b.item.dayOfWeek}:${b.item.mealType}`;
      return aKey.localeCompare(bKey);
    });
    const entries = await db.transaction(async (tx) => {
      const saved = [];
      for (const { item, propertyId } of inputs) {
        saved.push(await upsertMealPlanSlot(
          tx,
          item,
          propertyId,
          { fillEmptyOnly: parsed.data.fillEmptyOnly },
        ));
      }
      return saved;
    });
    await Promise.all(
      entries
        .filter((entry) => entry.rating === "love" || entry.rating === "skip")
        .map((entry) =>
          extractAndSaveMealMemories(scope.householdId, Number(entry.id))
        ),
    );
    if (entries.length) await recordMealChange(scope, entries[0], entries.length);
    res.json(entries.map(entryToJson));
  } catch (err) {
    req.log.error({ err }, "Failed to save meal plan entries");
    res.status(500).json({ error: "Internal server error" });
  }
});

const MEAL_SLOT_TYPES = ["breakfast", "lunch", "dinner", "snack"] as const;
const MAX_MEAL_NOTES = 2_000;

/** A Monday as YYYY-MM-DD (meal plan weeks are Monday-based, in UTC). */
function isMondayDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value && date.getUTCDay() === 1;
}

router.patch("/meal-plans/:id", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    const id = Number(req.params.id);
    if (isNaN(id)) {
      res.status(400).json({ error: "Invalid id" });
      return;
    }

    const { meal, rating, notes, weekStart, dayOfWeek, mealType, swap } = req.body ?? {};
    const VALID_PLAN_RATINGS = ["love", "ok", "skip", null];

    const updates: Record<string, unknown> = {};
    if (meal !== undefined) {
      if (typeof meal !== "string" || !meal.trim() || meal.trim().length > 100) {
        res.status(400).json({ error: "meal must be between 1 and 100 characters" });
        return;
      }
      updates.meal = meal.trim();
    }
    if (rating !== undefined) {
      if (!VALID_PLAN_RATINGS.includes(rating)) {
        res.status(400).json({ error: "rating must be love | ok | skip | null" });
        return;
      }
      updates.rating = rating;
    }
    if (notes !== undefined) {
      if (notes !== null && (typeof notes !== "string" || notes.length > MAX_MEAL_NOTES)) {
        res.status(400).json({ error: `notes must be text up to ${MAX_MEAL_NOTES} characters` });
        return;
      }
      updates.notes = typeof notes === "string" && notes.trim() ? notes.trim() : null;
    }

    // Moving to another slot: any of weekStart / dayOfWeek / mealType.
    const moving = weekStart !== undefined || dayOfWeek !== undefined || mealType !== undefined;
    if (weekStart !== undefined && !isMondayDate(weekStart)) {
      res.status(400).json({ error: "weekStart must be a Monday (YYYY-MM-DD)" });
      return;
    }
    if (dayOfWeek !== undefined && (!Number.isInteger(dayOfWeek) || dayOfWeek < 0 || dayOfWeek > 6)) {
      res.status(400).json({ error: "dayOfWeek must be 0–6" });
      return;
    }
    if (mealType !== undefined && !MEAL_SLOT_TYPES.includes(mealType)) {
      res.status(400).json({ error: "mealType must be breakfast | lunch | dinner | snack" });
      return;
    }
    if (!moving && Object.keys(updates).length === 0) {
      res.status(400).json({ error: "Nothing to change" });
      return;
    }

    if (scope.propertyIds.length === 0) {
      res.status(404).json({ error: "Not found" });
      return;
    }

    const result = await db.transaction(async (tx) => {
      const [current] = await tx
        .select()
        .from(mealPlansTable)
        .where(and(eq(mealPlansTable.id, id), inArray(mealPlansTable.propertyId, scope.propertyIds)))
        .for("update");
      if (!current) return { status: 404 as const };
      if (moving) {
        const target = {
          weekStart: (weekStart ?? current.weekStart) as string,
          dayOfWeek: (dayOfWeek ?? current.dayOfWeek) as number,
          mealType: (mealType ?? current.mealType) as string,
        };
        const sameSlot = target.weekStart === current.weekStart
          && target.dayOfWeek === current.dayOfWeek && target.mealType === current.mealType;
        if (!sameSlot) {
          const [occupant] = await tx
            .select()
            .from(mealPlansTable)
            .where(and(
              eq(mealPlansTable.propertyId, current.propertyId),
              eq(mealPlansTable.weekStart, target.weekStart),
              eq(mealPlansTable.dayOfWeek, target.dayOfWeek),
              eq(mealPlansTable.mealType, target.mealType),
            ))
            .for("update");
          if (occupant && swap !== true) {
            return { status: 409 as const, occupant: occupant.meal };
          }
          if (occupant) {
            // Park the other meal outside any real slot, then trade places.
            await tx.update(mealPlansTable).set({ dayOfWeek: -1 }).where(eq(mealPlansTable.id, occupant.id));
            await tx.update(mealPlansTable).set({ ...updates, ...target }).where(eq(mealPlansTable.id, current.id));
            await tx.update(mealPlansTable).set({
              weekStart: current.weekStart,
              dayOfWeek: current.dayOfWeek,
              mealType: current.mealType,
            }).where(eq(mealPlansTable.id, occupant.id));
          } else {
            await tx.update(mealPlansTable).set({ ...updates, ...target }).where(eq(mealPlansTable.id, current.id));
          }
          const [moved] = await tx.select().from(mealPlansTable).where(eq(mealPlansTable.id, current.id));
          return { status: 200 as const, entry: moved };
        }
      }
      if (Object.keys(updates).length === 0) return { status: 200 as const, entry: current };
      const [entry] = await tx.update(mealPlansTable).set(updates).where(eq(mealPlansTable.id, current.id)).returning();
      return { status: 200 as const, entry };
    });

    if (result.status === 404) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    if (result.status === 409) {
      res.status(409).json({ error: "That slot already has a meal", occupant: result.occupant });
      return;
    }
    if (rating !== undefined) {
      await extractAndSaveMealMemories(scope.householdId, id);
    }
    if (meal !== undefined || dayOfWeek !== undefined || mealType !== undefined) await recordMealChange(scope, result.entry);
    res.json(entryToJson(result.entry));
  } catch (err) {
    req.log.error({ err }, "Failed to update meal plan entry");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.delete("/meal-plans/:id", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    const id = Number(req.params.id);
    if (isNaN(id)) {
      res.status(400).json({ error: "Invalid id" });
      return;
    }

    if (scope.propertyIds.length === 0) {
      res.status(404).json({ error: "Not found" });
      return;
    }

    const [deleted] = await db
      .delete(mealPlansTable)
      .where(and(eq(mealPlansTable.id, id), inArray(mealPlansTable.propertyId, scope.propertyIds)))
      .returning();
    if (!deleted) {
      res.status(404).json({ error: "Not found" });
      return;
    }
    res.status(204).send();
  } catch (err) {
    req.log.error({ err }, "Failed to delete meal plan entry");
    res.status(500).json({ error: "Internal server error" });
  }
});

// ── Per-member meal ratings ───────────────────────────────────────────────────

const VALID_RATINGS = ["love", "ok", "skip"];

async function resolveAuthorizedMealPlan(
  mealPlanId: number,
  propertyIds: number[],
): Promise<typeof mealPlansTable.$inferSelect | null> {
  if (propertyIds.length === 0) return null;
  const [plan] = await db
    .select()
    .from(mealPlansTable)
    .where(and(eq(mealPlansTable.id, mealPlanId), inArray(mealPlansTable.propertyId, propertyIds)))
    .limit(1);
  return plan ?? null;
}

router.get("/meal-ratings", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    const mealPlanId = Number(req.query.mealPlanId);
    if (!mealPlanId || isNaN(mealPlanId)) {
      res.status(400).json({ error: "mealPlanId required" });
      return;
    }

    const plan = await resolveAuthorizedMealPlan(mealPlanId, scope.propertyIds);
    if (!plan) {
      res.status(404).json({ error: "Not found" });
      return;
    }

    const rows = await db
      .select()
      .from(mealRatingsTable)
      .where(eq(mealRatingsTable.mealPlanId, mealPlanId));
    res.json(rows.map(ratingToJson));
  } catch (err) {
    req.log.error({ err }, "Failed to get meal ratings");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.post("/meal-ratings", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    const { mealPlanId, memberId, rating } = req.body ?? {};
    if (!mealPlanId || !memberId || !rating) {
      res.status(400).json({ error: "mealPlanId, memberId, rating required" });
      return;
    }
    if (!VALID_RATINGS.includes(rating)) {
      res.status(400).json({ error: "rating must be love | ok | skip" });
      return;
    }
    const mealPlanIdNum = Number(mealPlanId);
    const memberIdNum = Number(memberId);
    if (isNaN(mealPlanIdNum) || isNaN(memberIdNum)) {
      res.status(400).json({ error: "Invalid mealPlanId or memberId" });
      return;
    }

    const plan = await resolveAuthorizedMealPlan(mealPlanIdNum, scope.propertyIds);
    if (!plan) {
      res.status(404).json({ error: "Not found" });
      return;
    }

    const [member] = await db
      .select()
      .from(familyMembersTable)
      .where(and(eq(familyMembersTable.id, memberIdNum), eq(familyMembersTable.householdId, scope.householdId)))
      .limit(1);
    if (!member) {
      res.status(403).json({ error: "Member not authorized" });
      return;
    }

    // Upsert: update if exists, insert if not
    const existing = await db
      .select()
      .from(mealRatingsTable)
      .where(and(eq(mealRatingsTable.mealPlanId, mealPlanIdNum), eq(mealRatingsTable.memberId, memberIdNum)))
      .limit(1);

    let row: any;
    if (existing.length > 0) {
      const [updated] = await db
        .update(mealRatingsTable)
        .set({ rating })
        .where(eq(mealRatingsTable.id, existing[0].id))
        .returning();
      row = updated;
    } else {
      const [inserted] = await db
        .insert(mealRatingsTable)
        .values({ mealPlanId: mealPlanIdNum, memberId: memberIdNum, rating })
        .returning();
      row = inserted;
    }

    await extractAndSaveMealMemories(scope.householdId, mealPlanIdNum);
    res.json(ratingToJson(row));
  } catch (err) {
    req.log.error({ err }, "Failed to upsert meal rating");
    res.status(500).json({ error: "Internal server error" });
  }
});

router.delete("/meal-ratings/:id", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    const id = Number(req.params.id);
    if (isNaN(id)) {
      res.status(400).json({ error: "Invalid id" });
      return;
    }

    if (scope.propertyIds.length === 0) {
      res.status(404).json({ error: "Not found" });
      return;
    }

    const [row] = await db
      .select({ rating: mealRatingsTable })
      .from(mealRatingsTable)
      .innerJoin(mealPlansTable, eq(mealRatingsTable.mealPlanId, mealPlansTable.id))
      .where(and(eq(mealRatingsTable.id, id), inArray(mealPlansTable.propertyId, scope.propertyIds)))
      .limit(1);
    if (!row) {
      res.status(404).json({ error: "Not found" });
      return;
    }

    await db.delete(mealRatingsTable).where(eq(mealRatingsTable.id, id));
    res.status(204).send();
  } catch (err) {
    req.log.error({ err }, "Failed to delete meal rating");
    res.status(500).json({ error: "Internal server error" });
  }
});

export default router;
