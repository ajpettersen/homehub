// Run: pnpm --filter @workspace/home-hub-web run test:ingredients (Node 24 strips the types).
import assert from "node:assert/strict";
import { ingredientView, scaleAmount, formatNumber, cleanItemName } from "../src/lib/ingredients.ts";

const v = (name, quantity, factor) => ingredientView({ name, quantity }, factor);

assert.deepEqual(v("1/2 cup shredded cheddar cheese"), { name: "Shredded cheddar cheese", amount: "½ cup" });
assert.deepEqual(v("cheddar cheese", "1/2"), { name: "Cheddar cheese", amount: "½" });
assert.deepEqual(v("tomatoes", "1/2"), { name: "Tomatoes", amount: "½" });
assert.deepEqual(v("2 lbs chicken breast"), { name: "Chicken breast", amount: "2 lbs" });
assert.deepEqual(v("1 (15 oz) can black beans"), { name: "Black beans", amount: "1 (15 oz) can" });
assert.deepEqual(v("8 flour tortillas"), { name: "Flour tortillas", amount: "8" });
assert.deepEqual(v("Salt and pepper to taste"), { name: "Salt and pepper to taste", amount: "" });
assert.deepEqual(v("1 1/2 tsp cumin"), { name: "Cumin", amount: "1½ tsp" });
assert.deepEqual(v("2-3 cloves garlic, minced"), { name: "Garlic, minced", amount: "2–3 cloves" });
assert.deepEqual(v("1/2 cup shredded cheddar cheese", undefined, 2), { name: "Shredded cheddar cheese", amount: "1 cup" });
assert.deepEqual(v("tortillas", "8", 0.5), { name: "Tortillas", amount: "4" });
assert.deepEqual(v("onion", "1 medium", 1.5), { name: "Onion", amount: "1½ medium" });
assert.deepEqual(v("2 eggs"), { name: "Eggs", amount: "2" });
assert.deepEqual(v("½ onion, diced"), { name: "Onion, diced", amount: "½" });
assert.equal(scaleAmount("a pinch"), "a pinch");
assert.equal(formatNumber(0.333), "⅓");
assert.equal(formatNumber(2.4), "2.4");
assert.equal(cleanItemName("1/2 cheddar cheese"), "Cheddar cheese");
assert.equal(cleanItemName("milk"), "Milk");
console.log("ingredients: all passed");
