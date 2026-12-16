// Which shopping list Kitchen and Home's quick add use (src/lib/shoppingLists.ts).
import assert from "node:assert/strict";
const { mainShoppingList, openCount, otherListsWithItems, shoppingListLabel } = await import("../src/lib/shoppingLists.ts");

const cabin = { id: "1", name: "Groceries", propertyId: "20", propertyName: "Cabin", itemCount: 5, checkedCount: 0 };
const house = { id: "2", name: "Weekly Shopping", propertyId: "10", propertyName: "Home", itemCount: 3, checkedCount: 3 };
const houseSecond = { id: "3", name: "Shopping List", propertyId: "10", propertyName: "Home", itemCount: 4, checkedCount: 1 };
const lists = [cabin, house, houseSecond];

assert.equal(openCount(house), 0);
assert.equal(openCount(houseSecond), 3);
assert.equal(openCount({ itemCount: 1, checkedCount: 3 }), 0, "never negative");
assert.equal(mainShoppingList(lists, "10")?.id, "2", "the main home's oldest list, not the household's oldest (the cabin's)");
assert.equal(mainShoppingList(lists, 10)?.id, "2", "numeric property ids");
assert.equal(mainShoppingList(lists, "10", "1")?.id, "1", "an Activity link's list wins");
assert.equal(mainShoppingList(lists, "10", "99")?.id, "2", "an unknown list falls back");
assert.equal(mainShoppingList(lists, "77")?.id, "1", "no list at that home: the oldest");
assert.equal(mainShoppingList([], "10"), undefined);
assert.equal(mainShoppingList(undefined, "10"), undefined);
assert.deepEqual(otherListsWithItems(lists, "2").map(l => l.id), ["1", "3"], "most to buy first");
assert.deepEqual(otherListsWithItems(lists, "1").map(l => l.id), ["3"], "empty lists left out");
assert.equal(shoppingListLabel(cabin, lists), "Groceries · Cabin", "home named when lists span homes");
assert.equal(shoppingListLabel(house, [house, houseSecond]), "Weekly Shopping", "one home: just the name");
console.log("shopping lists: ok");
