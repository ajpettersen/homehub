// Which home Maintenance, Kitchen and Home's quick add open on (src/lib/mainHome.ts).
import assert from "node:assert/strict";
const { mainHome, openingHome } = await import("../src/lib/mainHome.ts");

const cabin = { id: "1", name: "Lake Cabin", type: "cabin" };
const house = { id: "2", name: "Pettersen Home", type: "house" };
const houseTypedCabin = { id: "2", name: "Pettersen Home", type: "cabin" };

assert.equal(mainHome([cabin, house])?.id, "2", "a house-typed home wins over the older cabin");
assert.equal(mainHome([cabin, houseTypedCabin])?.id, "2", "a main house saved as 'cabin' (old Add property default) still wins by name");
assert.equal(mainHome([{ id: "1", name: "Up North", type: "cabin" }, { id: "2", name: "Rental", type: "cabin" }])?.id, "1", "nothing to go on: the oldest");
assert.equal(mainHome([]), undefined);
assert.equal(openingHome([cabin, house], "house")?.id, "2", "the built-in default");
assert.equal(openingHome([cabin, house], undefined)?.id, "2");
assert.equal(openingHome([cabin, house], "1")?.id, "1", "a home picked in Settings (an id) is honoured");
assert.equal(openingHome([cabin, house], "99")?.id, "2", "a deleted home falls back to the main one");
assert.equal(openingHome([cabin, house], "vehicles")?.id, "2", "not a home: the main one");
assert.equal(openingHome([cabin, houseTypedCabin], "house")?.id, "2", "no house-typed home: still the main house, not the cabin");
console.log("main home: ok");
