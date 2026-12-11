import { db, mealPlansTable, recipesTable, recipeTagsTable } from "@workspace/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import { cleanMealTypes, guessMealTypesFromName, type RecipeMealType } from "./recipeMealTypes";

export { RECIPE_MEAL_TYPES, cleanMealTypes, guessMealTypesFromName, type RecipeMealType } from "./recipeMealTypes";

/**
 * When a cookbook recipe is eaten (breakfast, lunch, dinner, snack) and
 * whether it's a favorite (migration 0068, `recipe_tags`). Recipes without a
 * row are untagged: the planner then guesses from past meals and the name.
 */
export class RecipeTagsNeedMigration extends Error {}

export interface RecipeTagInfo {
  mealTypes: RecipeMealType[];
  mealTypesSource: "auto" | "parent";
  favorite: boolean;
}

function missingTable(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.code === "42P01" || e?.cause?.code === "42P01";
}

/** Tags for these recipes; an empty map before migration 0068. */
export async function readRecipeTags(recipeIds: number[]): Promise<Map<number, RecipeTagInfo>> {
  const map = new Map<number, RecipeTagInfo>();
  if (recipeIds.length === 0) return map;
  try {
    const rows = await db.select().from(recipeTagsTable).where(inArray(recipeTagsTable.recipeId, recipeIds));
    for (const row of rows) {
      map.set(row.recipeId, {
        mealTypes: cleanMealTypes(row.mealTypes) ?? [],
        mealTypesSource: row.mealTypesSource === "parent" ? "parent" : "auto",
        favorite: row.favorite,
      });
    }
  } catch (err) {
    if (!missingTable(err)) throw err;
  }
  return map;
}

/** Save a person's choice. Hand-set meal types are never re-guessed. */
export async function saveRecipeTags(
  recipeId: number,
  change: { mealTypes?: RecipeMealType[]; favorite?: boolean },
): Promise<void> {
  const set: Record<string, unknown> = { updatedAt: new Date() };
  if (change.mealTypes) {
    set.mealTypes = change.mealTypes;
    set.mealTypesSource = "parent";
  }
  if (change.favorite !== undefined) set.favorite = change.favorite;
  try {
    await db.insert(recipeTagsTable).values({
      recipeId,
      mealTypes: change.mealTypes ?? [],
      mealTypesSource: change.mealTypes ? "parent" : "auto",
      favorite: change.favorite ?? false,
    }).onConflictDoUpdate({ target: recipeTagsTable.recipeId, set });
  } catch (err) {
    if (missingTable(err)) throw new RecipeTagsNeedMigration("Migration 0068 hasn't been applied");
    throw err;
  }
}

type Classifier = (names: string[]) => Promise<Map<string, RecipeMealType[]>>;

const lastAiRun = new Map<number, number>();
const AI_EVERY_MS = 10 * 60_000;
const AI_MAX_NAMES = 120;

/**
 * Tag every untagged recipe of a property once: the slots it was planned in
 * before, else its name, else (one batched AI call, at most every 10 minutes
 * per household) the model's guess, else dinner. Returns how many were tagged.
 */
export async function autoTagRecipes(
  householdId: number,
  propertyId: number,
  classify: Classifier | null,
  now = Date.now(),
): Promise<{ tagged: number; needsMigration: boolean }> {
  const recipes = await db.select({ id: recipesTable.id, name: recipesTable.name })
    .from(recipesTable).where(eq(recipesTable.propertyId, propertyId));
  let existing: Map<number, RecipeTagInfo>;
  try {
    existing = new Map();
    const rows = recipes.length
      ? await db.select().from(recipeTagsTable).where(inArray(recipeTagsTable.recipeId, recipes.map(r => r.id)))
      : [];
    for (const row of rows) existing.set(row.recipeId, {
      mealTypes: cleanMealTypes(row.mealTypes) ?? [],
      mealTypesSource: row.mealTypesSource === "parent" ? "parent" : "auto",
      favorite: row.favorite,
    });
  } catch (err) {
    if (missingTable(err)) return { tagged: 0, needsMigration: true };
    throw err;
  }
  const untagged = recipes.filter(r => (existing.get(r.id)?.mealTypes.length ?? 0) === 0 && existing.get(r.id)?.mealTypesSource !== "parent");
  if (untagged.length === 0) return { tagged: 0, needsMigration: false };

  const history = await db.select({
    meal: sql<string>`lower(btrim(${mealPlansTable.meal}))`,
    mealType: mealPlansTable.mealType,
    uses: sql<number>`count(*)::int`,
  }).from(mealPlansTable)
    .where(and(eq(mealPlansTable.propertyId, propertyId), inArray(sql`lower(btrim(${mealPlansTable.meal}))`, untagged.map(r => r.name.trim().toLowerCase()))))
    .groupBy(sql`lower(btrim(${mealPlansTable.meal}))`, mealPlansTable.mealType);
  const byName = new Map<string, RecipeMealType[]>();
  for (const row of history) {
    const type = cleanMealTypes([row.mealType])?.[0];
    if (!type) continue;
    byName.set(row.meal, [...(byName.get(row.meal) ?? []), type]);
  }

  const decided = new Map<number, RecipeMealType[]>();
  const unknown: typeof untagged = [];
  for (const recipe of untagged) {
    const fromHistory = byName.get(recipe.name.trim().toLowerCase());
    const guess = fromHistory?.length ? cleanMealTypes(fromHistory) : guessMealTypesFromName(recipe.name);
    if (guess?.length) decided.set(recipe.id, guess);
    else unknown.push(recipe);
  }

  if (unknown.length && classify && now - (lastAiRun.get(householdId) ?? 0) >= AI_EVERY_MS) {
    lastAiRun.set(householdId, now);
    try {
      const answers = await classify(unknown.slice(0, AI_MAX_NAMES).map(r => r.name));
      for (const recipe of unknown) {
        const types = answers.get(recipe.name);
        if (types?.length) decided.set(recipe.id, types);
      }
    } catch {
      // The AI step is a nicety: anything it didn't sort falls back to dinner.
    }
  }
  for (const recipe of unknown) if (!decided.has(recipe.id)) decided.set(recipe.id, ["dinner"]);

  for (const [recipeId, mealTypes] of decided) {
    await db.insert(recipeTagsTable).values({ recipeId, mealTypes, mealTypesSource: "auto" })
      .onConflictDoUpdate({
        target: recipeTagsTable.recipeId,
        set: { mealTypes, updatedAt: new Date() },
        setWhere: sql`${recipeTagsTable.mealTypesSource} <> 'parent'`,
      });
  }
  return { tagged: decided.size, needsMigration: false };
}

/** Forget the AI throttle (tests). */
export function resetRecipeTagThrottle(): void {
  lastAiRun.clear();
}
