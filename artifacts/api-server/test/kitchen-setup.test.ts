// Meal & shopping setup: when each adult is asked, and what answers are kept.
import assert from "node:assert/strict";
import {
  MAX_SETUP_PROMPTS,
  PROMPT_GAP_MS,
  cleanHouseholdAnswers,
  cleanPersonalAnswers,
  mealProfileLines,
  shouldPrompt,
  type PromptState,
} from "../src/lib/kitchenSetupRules";

const now = new Date("2026-12-12T18:00:00Z");
const ago = (ms: number) => new Date(now.getTime() - ms);
const HOUR = 60 * 60 * 1000;
const state = (change: Partial<PromptState>): PromptState => ({ promptsShown: 0, lastPromptedAt: null, neverAt: null, completedAt: null, ...change });

// Never asked before (an account from before this existed, too): ask.
assert.equal(shouldPrompt(null, null, now), true);
assert.equal(shouldPrompt(state({}), ago(90 * 24 * HOUR), now), true);

// Asked an hour ago in this same sign-in: not again yet.
const session = ago(30 * 24 * HOUR);
assert.equal(shouldPrompt(state({ promptsShown: 1, lastPromptedAt: ago(HOUR) }), session, now), false);
// Reloading or a second device signed in earlier doesn't count as a new sign-in.
assert.equal(shouldPrompt(state({ promptsShown: 1, lastPromptedAt: ago(HOUR) }), ago(2 * HOUR), now), false);
// A sign-in since the last prompt: ask.
assert.equal(shouldPrompt(state({ promptsShown: 1, lastPromptedAt: ago(2 * HOUR) }), ago(HOUR), now), true);
// Still signed in three days later: ask (phones stay signed in for months).
assert.equal(shouldPrompt(state({ promptsShown: 1, lastPromptedAt: ago(PROMPT_GAP_MS - 1000) }), session, now), false);
assert.equal(shouldPrompt(state({ promptsShown: 1, lastPromptedAt: ago(PROMPT_GAP_MS) }), session, now), true);
assert.equal(shouldPrompt(state({ promptsShown: 2, lastPromptedAt: ago(PROMPT_GAP_MS) }), null, now), true);

// Three is the most, whatever else is true.
assert.equal(MAX_SETUP_PROMPTS, 3);
assert.equal(shouldPrompt(state({ promptsShown: 3, lastPromptedAt: ago(30 * 24 * HOUR) }), ago(HOUR), now), false);
// "Never" and finishing both stop it at once.
assert.equal(shouldPrompt(state({ promptsShown: 1, lastPromptedAt: ago(10 * 24 * HOUR), neverAt: ago(HOUR) }), ago(HOUR), now), false);
assert.equal(shouldPrompt(state({ completedAt: ago(HOUR) }), null, now), false);

// Answers: only this household's people and stores, bounded numbers and text.
const parents = new Set([1, 2]);
const kids = new Set([3, 4]);
const cleaned = cleanHouseholdAnswers({
  cooks: [1, 1, 3, 99, "2"],
  nightsOut: 2,
  shoppingDay: 7,
  budgetCents: 25_000,
  planning: `  We plan   on Sunday.\n${"x".repeat(400)}`,
  kids: [
    { memberId: 3, likes: " tacos ", wontEat: "" },
    { memberId: 3, likes: "again", wontEat: "" },
    { memberId: 1, likes: "a parent isn't a kid", wontEat: "" },
    { memberId: 4, likes: "", wontEat: "" },
    "nonsense",
  ],
  extra: "dropped",
}, parents, kids);
assert.deepEqual(cleaned.cooks, [1]);
assert.equal(cleaned.nightsOut, 2);
assert.equal(cleaned.shoppingDay, null);
assert.equal(cleaned.budgetCents, 25_000);
assert.equal(cleaned.planning.length, 300);
assert.ok(cleaned.planning.startsWith("We plan on Sunday. x"));
assert.deepEqual(cleaned.kids, [{ memberId: 3, likes: "tacos", wontEat: "" }]);
assert.equal("extra" in cleaned, false);
assert.deepEqual(cleanHouseholdAnswers(null, parents, kids), { cooks: [], nightsOut: null, shoppingDay: null, budgetCents: null, planning: "", kids: [] });
assert.equal(cleanHouseholdAnswers({ budgetCents: 999_999_999 }, parents, kids).budgetCents, null);
assert.equal(cleanHouseholdAnswers({ nightsOut: 2.5 }, parents, kids).nightsOut, null);

const mine = cleanPersonalAnswers({ cookNights: [5, 1, 1, 9], usualStoreId: 12, likes: " spicy ", dislikes: 7 }, new Set([10, 11]));
assert.deepEqual(mine, { cookNights: [1, 5], usualStoreId: null, likes: "spicy", dislikes: "" });
assert.equal(cleanPersonalAnswers({ usualStoreId: 11 }, new Set([10, 11])).usualStoreId, 11);

// What the assistant is told.
const lines = mealProfileLines(
  { cooks: [1, 2], nightsOut: 1, shoppingDay: 0, budgetCents: 25_000, planning: "Leftovers on Thursdays.", kids: [{ memberId: 3, likes: "tacos", wontEat: "mushrooms" }, { memberId: 77, likes: "gone", wontEat: "" }] },
  [{ name: "Emily", answers: { cookNights: [1, 3], usualStoreId: 10, likes: "", dislikes: "olives" } }],
  new Map([[1, "AJ"], [2, "Emily"], [3, "Holden"]]),
  new Map([[10, "Trader Joe's"]]),
);
assert.deepEqual(lines, [
  "Usually cooks: AJ and Emily.",
  "Eats out or gets takeout about 1 night a week.",
  "Main grocery shopping day: Sunday.",
  "Weekly grocery budget: about 250 dollars.",
  "How they plan meals: Leftovers on Thursdays.",
  "Holden likes: tacos",
  "Holden won't eat: mushrooms",
  "Emily usually cooks on Monday, Wednesday.",
  "Emily doesn't like: olives",
  "Emily usually shops at Trader Joe's.",
]);
assert.deepEqual(mealProfileLines(null, [], new Map(), new Map()), []);

console.log("kitchen setup rules: ok");
