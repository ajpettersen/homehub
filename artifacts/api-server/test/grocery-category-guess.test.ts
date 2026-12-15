import assert from "node:assert/strict";
import { guessGroceryCategory } from "../src/lib/groceryCategoryGuess";

// The survey's items (2026-12-15) that landed under Other.
assert.equal(guessGroceryCategory("Milk"), "dairy");
assert.equal(guessGroceryCategory("Bananas"), "produce");
assert.equal(guessGroceryCategory("Coffee"), "beverages");
assert.equal(guessGroceryCategory("Takis"), "snacks");
assert.equal(guessGroceryCategory("takis!"), "snacks");

// Catalogue names and longer names that contain one.
assert.equal(guessGroceryCategory("Whole milk"), "dairy");
assert.equal(guessGroceryCategory("organic whole milk"), "dairy");
assert.equal(guessGroceryCategory("Hot dog buns"), "bread");
assert.equal(guessGroceryCategory("hot dogs"), "meat");
assert.equal(guessGroceryCategory("Peanut butter"), "canned");
assert.equal(guessGroceryCategory("ice cream sandwiches"), "frozen");
assert.equal(guessGroceryCategory("Chocolate milk"), "dairy");
assert.equal(guessGroceryCategory("Paper towels"), "household");
assert.equal(guessGroceryCategory("Vegetable oil"), "canned");

// The last word is usually the thing.
assert.equal(guessGroceryCategory("milk chocolate"), "snacks");
assert.equal(guessGroceryCategory("2 gallons milk"), "dairy");
assert.equal(guessGroceryCategory("bag of chips"), "snacks");
assert.equal(guessGroceryCategory("strawberries"), "produce");
assert.equal(guessGroceryCategory("Cherry tomatoes"), "produce");
assert.equal(guessGroceryCategory("cookies"), "snacks");
assert.equal(guessGroceryCategory("chicken noodle soup"), "canned");
assert.equal(guessGroceryCategory("frozen lasagna"), "frozen");
assert.equal(guessGroceryCategory("bar soap"), "household");

// Nothing known: null (shown under Other), never a guess from thin air.
assert.equal(guessGroceryCategory("birthday present for Leo"), null);
assert.equal(guessGroceryCategory("xyzzy"), null);
assert.equal(guessGroceryCategory("   "), null);

// Same name, same answer.
assert.equal(guessGroceryCategory("Takis"), guessGroceryCategory("TAKIS"));

// A huge name is cheap (the security review found the phrase search was cubic in words).
const started = Date.now();
assert.equal(guessGroceryCategory("q ".repeat(200_000)), null);
assert.equal(guessGroceryCategory(`milk ${"q ".repeat(200_000)}`), "dairy");
assert.ok(Date.now() - started < 500, `took ${Date.now() - started} ms`);

console.log("grocery-category-guess: ok");
