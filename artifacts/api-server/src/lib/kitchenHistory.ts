import {
  kitchenArchivesTable,
  type ArchivedGroceryItem,
  type ArchivedMeal,
} from "@workspace/db";
import { and, desc, eq, inArray, notInArray } from "drizzle-orm";

/** Archives kept per home and kind; older ones are pruned when a new one is saved. */
export const ARCHIVES_KEPT = 100;
/** The most items one archive keeps, and one reuse adds (well above any real list, so a clear never loses items). */
export const ARCHIVE_MAX_ITEMS = 1000;

export function isMissingTable(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } } | null;
  return e?.code === "42P01" || e?.cause?.code === "42P01";
}

/** A YYYY-MM-DD that is a real date and a Monday (meal-plan weeks are Monday-based, UTC). */
export function isMondayDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value && date.getUTCDay() === 1;
}

/** "Dec 7" style label for a week (or a day), in UTC so it never shifts. */
export function shortDate(dateOnly: string): string {
  return new Date(`${dateOnly}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

export function weekLabel(weekStart: string): string {
  return `Week of ${shortDate(weekStart)}`;
}

export function toArchivedGroceryItems(items: Array<{
  name: string; quantity: string | null; category: string | null; checked: boolean; addedBy: string | null; storeId: number | null;
}>): ArchivedGroceryItem[] {
  return items.slice(0, ARCHIVE_MAX_ITEMS).map(item => ({
    name: item.name,
    quantity: item.quantity ?? null,
    category: item.category ?? null,
    checked: item.checked,
    addedBy: item.addedBy ?? null,
    storeId: item.storeId ?? null,
  }));
}

export function toArchivedMeals(meals: Array<{ dayOfWeek: number; mealType: string; meal: string; notes: string | null }>): ArchivedMeal[] {
  return meals
    .filter(meal => ["breakfast", "lunch", "dinner", "snack"].includes(meal.mealType) && meal.meal.trim())
    .map(meal => ({ dayOfWeek: meal.dayOfWeek, mealType: meal.mealType as ArchivedMeal["mealType"], meal: meal.meal, notes: meal.notes ?? null }));
}

/**
 * Saves a snapshot inside the caller's transaction, in a savepoint, so a
 * missing table (migration 0081 not applied yet) skips the copy instead of
 * failing the clear. Returns the archive id, or null when it couldn't be kept.
 */
export async function saveArchive(tx: any, input: {
  propertyId: number;
  kind: "groceries" | "meals";
  reason?: "cleared" | "finished";
  label: string;
  weekStart?: string | null;
  entries: ArchivedGroceryItem[] | ArchivedMeal[];
}): Promise<number | null> {
  if (input.entries.length === 0) return null;
  try {
    return await tx.transaction(async (sp: any) => {
      const [row] = await sp.insert(kitchenArchivesTable).values({
        propertyId: input.propertyId,
        kind: input.kind,
        reason: input.reason ?? "cleared",
        label: input.label.slice(0, 120),
        weekStart: input.weekStart ?? null,
        entries: input.entries,
        entryCount: input.entries.length,
      }).returning({ id: kitchenArchivesTable.id });
      const keep = sp.select({ id: kitchenArchivesTable.id }).from(kitchenArchivesTable)
        .where(and(eq(kitchenArchivesTable.propertyId, input.propertyId), eq(kitchenArchivesTable.kind, input.kind)))
        .orderBy(desc(kitchenArchivesTable.createdAt), desc(kitchenArchivesTable.id))
        .limit(ARCHIVES_KEPT);
      await sp.delete(kitchenArchivesTable).where(and(
        eq(kitchenArchivesTable.propertyId, input.propertyId),
        eq(kitchenArchivesTable.kind, input.kind),
        notInArray(kitchenArchivesTable.id, keep),
      ));
      return row.id as number;
    });
  } catch (err) {
    if (isMissingTable(err)) return null;
    throw err;
  }
}

export async function loadArchive(tx: any, id: number, propertyIds: number[], kind: "groceries" | "meals") {
  if (!Number.isInteger(id) || propertyIds.length === 0) return null;
  const [row] = await tx.select().from(kitchenArchivesTable).where(and(
    eq(kitchenArchivesTable.id, id),
    eq(kitchenArchivesTable.kind, kind),
    inArray(kitchenArchivesTable.propertyId, propertyIds),
  )).limit(1);
  return row ?? null;
}

/** Order of a day's meals, then days Monday-first (meal plans store 0 = Sunday). */
export function mealSortKey(meal: { dayOfWeek: number; mealType: string }): number {
  const rank: Record<string, number> = { breakfast: 0, lunch: 1, dinner: 2, snack: 3 };
  return ((meal.dayOfWeek + 6) % 7) * 10 + (rank[meal.mealType] ?? 4);
}

