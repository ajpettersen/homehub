import assert from "node:assert/strict";
import { isMondayDate, mealSortKey, toArchivedGroceryItems, toArchivedMeals, weekLabel, ARCHIVE_MAX_ITEMS } from "../src/lib/kitchenHistory";
import { recipeProgress } from "../src/lib/recipePhotoProgress";
import { mealSlotLabel } from "../src/lib/mealPlanSlots";

// Weeks are Monday-based dates, nothing else.
assert.equal(isMondayDate("2026-12-07"), true);
assert.equal(isMondayDate("2026-12-08"), false);
assert.equal(isMondayDate("2026-02-30"), false);
assert.equal(isMondayDate("2026-12-07T00:00"), false);
assert.equal(isMondayDate(20261207), false);
assert.equal(weekLabel("2026-12-07"), "Week of Dec 7");

// Monday first, then breakfast, lunch, dinner, snack (0 = Sunday comes last).
const order = [
  { dayOfWeek: 0, mealType: "dinner" }, { dayOfWeek: 1, mealType: "dinner" },
  { dayOfWeek: 1, mealType: "breakfast" }, { dayOfWeek: 1, mealType: "lunch" }, { dayOfWeek: 2, mealType: "snack" },
].sort((a, b) => mealSortKey(a) - mealSortKey(b)).map(m => `${m.dayOfWeek}${m.mealType[0]}`);
assert.deepEqual(order, ["1b", "1l", "1d", "2s", "0d"]);

// Archived meals keep only real slots with a name.
assert.deepEqual(toArchivedMeals([
  { dayOfWeek: 1, mealType: "dinner", meal: "Tacos", notes: null },
  { dayOfWeek: 1, mealType: "brunch", meal: "Waffles", notes: null },
  { dayOfWeek: 2, mealType: "lunch", meal: "  ", notes: null },
]), [{ dayOfWeek: 1, mealType: "dinner", meal: "Tacos", notes: null }]);

// Archived grocery lists are capped.
const many = Array.from({ length: ARCHIVE_MAX_ITEMS + 5 }, (_, i) => ({ name: `Item ${i}`, quantity: null, category: null, checked: false, addedBy: null, storeId: null }));
assert.equal(toArchivedGroceryItems(many).length, ARCHIVE_MAX_ITEMS);

// Progress from a half-written answer: the title and running counts.
assert.deepEqual(recipeProgress('{"isRecipe":true,"name":"Grandma\\u0027s bread","ingredients":[{"name":"flour","quantity":"2 cups","category":"Pantry"},{"name":"egg","quantity":"1","category":"Da'),
  { name: "Grandma's bread", ingredients: 2, steps: 0 });
assert.deepEqual(recipeProgress('{"isRecipe":true,"name":"Bread","ingredients":[],"instructions":["Mix.","Bake 30 min","Cool'),
  { name: "Bread", ingredients: 0, steps: 2 });
assert.deepEqual(recipeProgress('{"isRe'), { ingredients: 0, steps: 0 });

// Home → Activity names the day with its date, so two Mondays don't read the same.
// dayOfWeek is 0 = Sunday, the last day of a Monday-based week.
assert.equal(mealSlotLabel("2026-12-07", 1, "dinner"), "Monday Dec 7 dinner");
assert.equal(mealSlotLabel("2026-12-14", 1, "dinner"), "Monday Dec 14 dinner");
assert.equal(mealSlotLabel("2026-12-07", 0, "lunch"), "Sunday Dec 13 lunch");
assert.equal(mealSlotLabel("2026-12-07", 6, "breakfast"), "Saturday Dec 12 breakfast");
assert.equal(mealSlotLabel("not a date", 1, "dinner"), "dinner");

console.log("kitchen-history: all passed");
