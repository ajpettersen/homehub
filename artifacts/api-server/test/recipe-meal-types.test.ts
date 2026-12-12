import assert from "node:assert/strict";
import { cleanMealTypes, guessMealTypesFromName } from "../src/lib/recipeMealTypes";

assert.deepEqual(guessMealTypesFromName("Blueberry pancakes"), ["breakfast"]);
assert.deepEqual(guessMealTypesFromName("Chicken quesadillas"), ["dinner"]);
assert.deepEqual(guessMealTypesFromName("Turkey sandwich"), ["lunch"]);
assert.deepEqual(guessMealTypesFromName("Grilled chicken sandwich"), ["lunch", "dinner"]);
assert.deepEqual(guessMealTypesFromName("Trail mix"), ["snack"]);
assert.deepEqual(guessMealTypesFromName("Breakfast burritos"), ["breakfast"]);
assert.equal(guessMealTypesFromName("Grandma's special"), null);

assert.deepEqual(cleanMealTypes(["dinner", "breakfast", "dinner"]), ["breakfast", "dinner"]);
assert.deepEqual(cleanMealTypes([]), []);
assert.equal(cleanMealTypes(["brunch"]), null);
assert.equal(cleanMealTypes("dinner"), null);
assert.equal(cleanMealTypes(["a", "b", "c", "d", "e"]), null);
console.log("recipe-meal-types: all passed");
