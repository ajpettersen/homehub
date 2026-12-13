import { Router } from "express";
import {
  db,
  groceryItemsTable,
  groceryListsTable,
  householdStoresTable,
  kitchenArchivesTable,
  mealPlansTable,
  type ArchivedGroceryItem,
  type ArchivedMeal,
} from "@workspace/db";
import { and, desc, eq, inArray, lt, sql } from "drizzle-orm";
import { getApprovedHouseholdScope } from "../middlewares/requireApprovedHousehold";
import {
  ARCHIVE_MAX_ITEMS,
  isMissingTable,
  isMondayDate,
  loadArchive,
  mealSortKey,
  saveArchive,
  shortDate,
  toArchivedGroceryItems,
  toArchivedMeals,
  weekLabel,
} from "../lib/kitchenHistory";
import { upsertMealPlanSlot } from "../lib/mealPlanSlots";
import { localToday } from "../lib/maintenanceDates";

/**
 * Kitchen history (migration 0081): clearing a grocery list or a week keeps a
 * copy, and any copy (or any past week still in the plan) can be used again.
 * Every route checks the home is one the signed-in account can see.
 */
const router = Router();

const normalize = (name: string) => name.trim().toLocaleLowerCase();
const PAST_WEEKS_SHOWN = 26;

async function loadList(listId: number, propertyIds: number[]) {
  if (!Number.isInteger(listId)) return null;
  const [list] = await db.select().from(groceryListsTable).where(eq(groceryListsTable.id, listId)).limit(1);
  return list && propertyIds.includes(list.propertyId) ? list : null;
}

/** Store ids of the household; a snapshot's store that was deleted since is dropped. */
async function householdStoreIds(householdId: number): Promise<Set<number>> {
  const rows = await db.select({ id: householdStoresTable.id }).from(householdStoresTable).where(eq(householdStoresTable.householdId, householdId));
  return new Set(rows.map(row => row.id));
}

// Clear a list in one tap: everything, or only what's in the cart ("finished shopping").
router.post("/grocery-lists/:id/clear", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    const list = await loadList(Number(req.params.id), scope.propertyIds);
    if (!list) { res.status(404).json({ error: "Not found" }); return; }
    const onlyChecked = req.body?.only === "checked";
    // The screen sends the ids it showed (and hid behind Undo), so an item
    // added meanwhile is never cleared with them.
    const rawIds = req.body?.itemIds;
    if (rawIds !== undefined && (!Array.isArray(rawIds) || rawIds.length > ARCHIVE_MAX_ITEMS)) { res.status(400).json({ error: "itemIds must be a list" }); return; }
    const itemIds = Array.isArray(rawIds) ? rawIds.map(Number).filter(Number.isInteger) : null;
    if (itemIds && itemIds.length === 0) { res.json({ cleared: 0, archiveId: null }); return; }
    const result = await db.transaction(async tx => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${list.id})`);
      const items = await tx.select().from(groceryItemsTable).where(and(
        eq(groceryItemsTable.listId, list.id),
        ...(onlyChecked ? [eq(groceryItemsTable.checked, true)] : []),
        ...(itemIds ? [inArray(groceryItemsTable.id, itemIds)] : []),
      )).orderBy(groceryItemsTable.createdAt);
      if (items.length === 0) return { cleared: 0, archiveId: null };
      // The household's own date: a US evening is already tomorrow in UTC.
      const today = localToday(req.body?.timezone);
      const archiveId = await saveArchive(tx, {
        propertyId: list.propertyId,
        kind: "groceries",
        reason: onlyChecked ? "finished" : "cleared",
        label: `${list.name} · ${shortDate(today)}`,
        entries: toArchivedGroceryItems(items),
      });
      await tx.delete(groceryItemsTable).where(inArray(groceryItemsTable.id, items.map(item => item.id)));
      return { cleared: items.length, archiveId };
    });
    res.json({ cleared: result.cleared, archiveId: result.archiveId === null ? null : String(result.archiveId) });
  } catch (err) {
    req.log.error({ errName: (err as Error)?.name }, "Failed to clear grocery list");
    res.status(500).json({ error: "Couldn't clear the list. Please try again." });
  }
});

/**
 * "Use this list again": archived items go back on a list unchecked, and the
 * copy stays in history. Names already on the list are skipped (a checked
 * one is unchecked again).
 */
async function reuseItems(req: any, res: any) {
  const scope = getApprovedHouseholdScope(res);
  const list = await loadList(Number(req.body?.listId), scope.propertyIds);
  if (!list) { res.status(404).json({ error: "List not found" }); return; }
  const stores = await householdStoreIds(scope.householdId);
  const result = await db.transaction(async tx => {
    const archive = await loadArchive(tx, Number(req.params.id), [list.propertyId], "groceries");
    if (!archive) return null;
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${list.id})`);
    const existing = await tx.select({ id: groceryItemsTable.id, name: groceryItemsTable.name, checked: groceryItemsTable.checked })
      .from(groceryItemsTable).where(eq(groceryItemsTable.listId, list.id));
    const onList = new Map(existing.map(item => [normalize(item.name), item]));
    let added = 0;
    let skipped = 0;
    const seen = new Set<string>();
    for (const item of (archive.entries as ArchivedGroceryItem[]).slice(0, ARCHIVE_MAX_ITEMS)) {
      if (typeof item?.name !== "string" || !item.name.trim()) continue;
      const key = normalize(item.name);
      if (seen.has(key)) continue;
      seen.add(key);
      const already = onList.get(key);
      if (already) {
        if (already.checked) {
          await tx.update(groceryItemsTable).set({ checked: false }).where(eq(groceryItemsTable.id, already.id));
          added += 1;
        } else skipped += 1;
        continue;
      }
      await tx.insert(groceryItemsTable).values({
        listId: list.id,
        name: item.name.trim().slice(0, 300),
        quantity: item.quantity ?? null,
        category: item.category ?? null,
        checked: false,
        addedBy: item.addedBy ?? null,
        storeId: item.storeId !== null && stores.has(item.storeId) ? item.storeId : null,
      });
      added += 1;
    }
    return { added, skipped };
  });
  if (!result) { res.status(404).json({ error: "That list is no longer in history." }); return; }
  res.json(result);
}

router.post("/kitchen-history/groceries/:id/reuse", async (req, res) => {
  try { await reuseItems(req, res); } catch (err) {
    req.log.error({ errName: (err as Error)?.name }, "Failed to reuse grocery list");
    res.status(isMissingTable(err) ? 404 : 500).json({ error: "Couldn't add that list." });
  }
});

// Clear a week's meal plan, keeping a copy in history.
router.post("/meal-plans/clear-week", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    const propertyId = Number(req.body?.propertyId);
    const weekStart = req.body?.weekStart;
    if (!Number.isInteger(propertyId) || !isMondayDate(weekStart)) { res.status(400).json({ error: "propertyId and a Monday weekStart are required" }); return; }
    if (!scope.propertyIds.includes(propertyId)) { res.status(403).json({ error: "Property not authorized" }); return; }
    const result = await db.transaction(async tx => {
      const meals = await tx.select().from(mealPlansTable).where(and(eq(mealPlansTable.propertyId, propertyId), eq(mealPlansTable.weekStart, weekStart)));
      if (meals.length === 0) return { cleared: 0, archiveId: null };
      const archiveId = await saveArchive(tx, {
        propertyId,
        kind: "meals",
        label: weekLabel(weekStart),
        weekStart,
        entries: toArchivedMeals(meals).sort((a, b) => mealSortKey(a) - mealSortKey(b)),
      });
      await tx.delete(mealPlansTable).where(inArray(mealPlansTable.id, meals.map(meal => meal.id)));
      return { cleared: meals.length, archiveId };
    });
    res.json({ cleared: result.cleared, archiveId: result.archiveId === null ? null : String(result.archiveId) });
  } catch (err) {
    req.log.error({ errName: (err as Error)?.name }, "Failed to clear meal plan week");
    res.status(500).json({ error: "Couldn't clear the week. Please try again." });
  }
});

// History for one home: cleared lists, or past weeks (still planned or cleared).
router.get("/kitchen-history", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    const propertyId = Number(req.query.propertyId);
    const kind = req.query.kind === "meals" ? "meals" : "groceries";
    if (!Number.isInteger(propertyId) || !scope.propertyIds.includes(propertyId)) { res.status(403).json({ error: "Property not authorized" }); return; }

    let archives: Array<typeof kitchenArchivesTable.$inferSelect> = [];
    let needsMigration = false;
    try {
      archives = await db.select().from(kitchenArchivesTable)
        .where(and(eq(kitchenArchivesTable.propertyId, propertyId), eq(kitchenArchivesTable.kind, kind)))
        .orderBy(desc(kitchenArchivesTable.createdAt), desc(kitchenArchivesTable.id))
        .limit(60);
    } catch (err) {
      if (!isMissingTable(err)) throw err;
      needsMigration = true;
    }

    if (kind === "groceries") {
      res.json({
        needsMigration,
        entries: archives.map(archive => ({
          id: `archive:${archive.id}`,
          archiveId: String(archive.id),
          label: archive.label,
          reason: archive.reason,
          createdAt: archive.createdAt.toISOString(),
          count: archive.entryCount,
          items: (archive.entries as ArchivedGroceryItem[]).map(item => ({ name: item.name, quantity: item.quantity ?? null })),
        })),
      });
      return;
    }

    // Weeks before the current one that still have meals in the plan.
    const currentWeek = isMondayDate(req.query.currentWeekStart) ? req.query.currentWeekStart : null;
    const planned = currentWeek
      ? await db.select({ weekStart: mealPlansTable.weekStart, dayOfWeek: mealPlansTable.dayOfWeek, mealType: mealPlansTable.mealType, meal: mealPlansTable.meal, notes: mealPlansTable.notes })
        .from(mealPlansTable)
        .where(and(eq(mealPlansTable.propertyId, propertyId), lt(mealPlansTable.weekStart, currentWeek)))
        .orderBy(desc(mealPlansTable.weekStart))
        .limit(PAST_WEEKS_SHOWN * 28)
      : [];
    const byWeek = new Map<string, ArchivedMeal[]>();
    for (const row of planned) {
      const week = String(row.weekStart);
      byWeek.set(week, [...(byWeek.get(week) ?? []), ...toArchivedMeals([row])]);
    }
    const weeks = [...byWeek.entries()].slice(0, PAST_WEEKS_SHOWN).map(([week, meals]) => ({
      id: `week:${week}`,
      weekStart: week,
      label: weekLabel(week),
      reason: "planned",
      createdAt: `${week}T00:00:00.000Z`,
      count: meals.length,
      meals: meals.sort((a, b) => mealSortKey(a) - mealSortKey(b)),
    }));
    const cleared = archives.map(archive => ({
      id: `archive:${archive.id}`,
      archiveId: String(archive.id),
      weekStart: archive.weekStart,
      label: `${archive.label} (cleared)`,
      reason: archive.reason,
      createdAt: archive.createdAt.toISOString(),
      count: archive.entryCount,
      meals: archive.entries as ArchivedMeal[],
    }));
    const entries = [...weeks, ...cleared].sort((a, b) => String(b.weekStart ?? b.createdAt).localeCompare(String(a.weekStart ?? a.createdAt)));
    res.json({ needsMigration, entries });
  } catch (err) {
    req.log.error({ errName: (err as Error)?.name }, "Failed to load kitchen history");
    res.status(500).json({ error: "Couldn't load history." });
  }
});

// Repeat a past week's meals into a week: only empty slots are filled.
router.post("/kitchen-history/meals/repeat", async (req, res) => {
  try {
    const scope = getApprovedHouseholdScope(res);
    const propertyId = Number(req.body?.propertyId);
    const toWeekStart = req.body?.toWeekStart;
    if (!Number.isInteger(propertyId) || !isMondayDate(toWeekStart)) { res.status(400).json({ error: "propertyId and a Monday toWeekStart are required" }); return; }
    if (!scope.propertyIds.includes(propertyId)) { res.status(403).json({ error: "Property not authorized" }); return; }

    let meals: ArchivedMeal[] = [];
    if (req.body?.archiveId !== undefined && req.body?.archiveId !== null) {
      const archive = await loadArchive(db, Number(req.body.archiveId), [propertyId], "meals").catch(err => { if (isMissingTable(err)) return null; throw err; });
      if (!archive) { res.status(404).json({ error: "That week is no longer in history." }); return; }
      meals = archive.entries as ArchivedMeal[];
    } else if (isMondayDate(req.body?.fromWeekStart) && req.body.fromWeekStart !== toWeekStart) {
      meals = toArchivedMeals(await db.select().from(mealPlansTable).where(and(eq(mealPlansTable.propertyId, propertyId), eq(mealPlansTable.weekStart, req.body.fromWeekStart))));
    } else {
      res.status(400).json({ error: "Say which week to repeat." });
      return;
    }

    const valid = meals.filter(meal => Number.isInteger(meal?.dayOfWeek) && meal.dayOfWeek >= 0 && meal.dayOfWeek <= 6
      && ["breakfast", "lunch", "dinner", "snack"].includes(meal?.mealType) && typeof meal?.meal === "string" && meal.meal.trim()).slice(0, 28);
    const result = await db.transaction(async tx => {
      const taken = await tx.select({ dayOfWeek: mealPlansTable.dayOfWeek, mealType: mealPlansTable.mealType }).from(mealPlansTable)
        .where(and(eq(mealPlansTable.propertyId, propertyId), eq(mealPlansTable.weekStart, toWeekStart)));
      const occupied = new Set(taken.map(slot => `${slot.dayOfWeek}:${slot.mealType}`));
      let added = 0;
      let skipped = 0;
      for (const meal of valid) {
        const key = `${meal.dayOfWeek}:${meal.mealType}`;
        if (occupied.has(key)) { skipped += 1; continue; }
        occupied.add(key);
        await upsertMealPlanSlot(tx, { weekStart: toWeekStart, dayOfWeek: meal.dayOfWeek, mealType: meal.mealType, meal: meal.meal.slice(0, 300), notes: meal.notes ?? null }, propertyId, { fillEmptyOnly: true });
        added += 1;
      }
      return { added, skipped };
    });
    res.json(result);
  } catch (err) {
    req.log.error({ errName: (err as Error)?.name }, "Failed to repeat meal plan week");
    res.status(500).json({ error: "Couldn't repeat that week." });
  }
});

export default router;
