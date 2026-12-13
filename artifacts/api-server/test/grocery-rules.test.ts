import assert from "node:assert/strict";
import { localToday } from "../src/lib/maintenanceDates";
import { checkGroceryItemUpdate } from "../src/lib/groceryItemUpdate";
import { cleanReceiptDate } from "../src/lib/groceryReceiptRules";

// 9:30 PM on Dec 13 in Minneapolis is already Dec 14 in UTC.
const usEvening = new Date("2026-12-14T03:30:00Z");
assert.equal(localToday("America/Chicago", usEvening), "2026-12-13");
assert.equal(localToday(undefined, usEvening), "2026-12-14");
assert.equal(localToday("Not/AZone", usEvening), "2026-12-14");
assert.equal(localToday(42, usEvening), "2026-12-14");
// Morning in Sydney is still the day before in UTC.
const sydneyMorning = new Date("2026-12-13T21:00:00Z");
assert.equal(localToday("Australia/Sydney", sydneyMorning), "2026-12-14");

// A receipt can't be from after the household's today, and today's is fine.
const sydneyToday = localToday("Australia/Sydney", sydneyMorning);
assert.equal(cleanReceiptDate("2026-12-14", sydneyToday), "2026-12-14");
assert.equal(cleanReceiptDate("2026-12-15", sydneyToday), null);
const chicagoToday = localToday("America/Chicago", usEvening);
assert.equal(cleanReceiptDate("2026-12-13", chicagoToday), "2026-12-13");
assert.equal(cleanReceiptDate("2026-12-14", chicagoToday), null);

// Item edits: right types pass, wrong ones are refused before the database.
assert.equal(checkGroceryItemUpdate({}), null);
assert.equal(checkGroceryItemUpdate({ name: "Milk", quantity: "2", category: null, checked: true, storeId: "3" }), null);
assert.equal(checkGroceryItemUpdate({ storeId: null, quantity: null }), null);
assert.equal(checkGroceryItemUpdate({ storeId: 3 }), null);
for (const bad of [
  { name: null }, { name: 5 }, { name: "  " }, { quantity: 2 }, { category: ["x"] },
  { checked: "yes" }, { checked: 1 }, { storeId: {} }, { storeId: true },
]) assert.equal(typeof checkGroceryItemUpdate(bad), "string", JSON.stringify(bad));
assert.equal(typeof checkGroceryItemUpdate(null), "string");
assert.equal(typeof checkGroceryItemUpdate([]), "string");

console.log("grocery rules: ok");
