import { mealPlansTable } from "@workspace/db";
import { and, desc, eq, sql } from "drizzle-orm";

export type MealPlanSlotInput = {
  weekStart: string | Date;
  dayOfWeek: number;
  mealType: "breakfast" | "lunch" | "dinner" | "snack";
  meal: string;
  notes?: string | null;
  rating?: "love" | "ok" | "skip" | null;
};

export async function upsertMealPlanSlot(
  tx: any,
  input: MealPlanSlotInput,
  propertyId: number,
  options: { fillEmptyOnly?: boolean } = {},
) {
  const weekStart = input.weekStart instanceof Date
    ? input.weekStart.toISOString().slice(0, 10)
    : input.weekStart;
  const lockKey =
    `meal-plan-slot:${propertyId}:${weekStart}:${input.dayOfWeek}:${input.mealType}`;
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`);
  const [existing] = await tx
    .select()
    .from(mealPlansTable)
    .where(and(
      eq(mealPlansTable.propertyId, propertyId),
      eq(mealPlansTable.weekStart, weekStart),
      eq(mealPlansTable.dayOfWeek, input.dayOfWeek),
      eq(mealPlansTable.mealType, input.mealType),
    ))
    .orderBy(desc(mealPlansTable.id))
    .limit(1);

  if (existing && options.fillEmptyOnly) return existing;

  if (existing) {
    const [updated] = await tx
      .update(mealPlansTable)
      .set({
        meal: input.meal.trim(),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
        ...(input.rating !== undefined ? { rating: input.rating } : {}),
      })
      .where(eq(mealPlansTable.id, existing.id))
      .returning();
    return updated;
  }

  const [created] = await tx
    .insert(mealPlansTable)
    .values({
      weekStart,
      dayOfWeek: input.dayOfWeek,
      mealType: input.mealType,
      meal: input.meal.trim(),
      notes: input.notes ?? null,
      rating: input.rating ?? null,
      propertyId,
    })
    .returning();
  return created;
}
/** Breakfast, lunch, dinner, then snack: use in every ORDER BY on meal_type (alphabetical put dinner before lunch). */
export const MEAL_TYPE_ORDER = sql`case ${mealPlansTable.mealType} when 'breakfast' then 0 when 'lunch' then 1 when 'dinner' then 2 when 'snack' then 3 else 4 end`;

const MEAL_TYPE_RANK: Record<string, number> = { breakfast: 0, lunch: 1, dinner: 2, snack: 3 };
/** The same order for rows already loaded. */
export function mealTypeRank(mealType: string): number {
  return MEAL_TYPE_RANK[mealType] ?? 4;
}

/**
 * "Monday Dec 14 dinner", for Home → Activity, so plans for two different
 * Mondays don't read the same. dayOfWeek is 0 = Sunday (getUTCDay()), inside
 * a Monday-based week.
 */
export function mealSlotLabel(weekStart: string, dayOfWeek: number, mealType: string): string {
  const date = new Date(`${weekStart}T00:00:00Z`);
  if (Number.isNaN(date.getTime()) || !Number.isInteger(dayOfWeek)) return mealType;
  date.setUTCDate(date.getUTCDate() + (dayOfWeek + 6) % 7);
  const day = date.toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric", timeZone: "UTC" }).replace(",", "");
  return `${day} ${mealType}`;
}
