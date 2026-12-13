// What may come back from a receipt photo: product names and a price for one,
// one of the household's own stores, a believable date. Nothing else.
import assert from "node:assert/strict";
import {
  MAX_RECEIPT_LINES,
  cleanConfirmedLines,
  cleanReceipt,
  cleanReceiptDate,
  cleanReceiptName,
} from "../src/lib/groceryReceiptRules";

const STORES = [{ id: 1, name: "Trader Joe's" }, { id: 2, name: "Target" }];
const TODAY = "2026-12-12";

// Names: plain words only.
assert.equal(cleanReceiptName("  Bananas "), "Bananas");
assert.equal(cleanReceiptName("Mac & cheese (2 boxes)"), "Mac & cheese (2 boxes)");
assert.equal(cleanReceiptName("2% Milk"), "2% Milk");
assert.equal(cleanReceiptName("Milk http://evil.example/x"), "Milk");
assert.equal(cleanReceiptName("VISA 4111111111111111"), "VISA");
assert.equal(cleanReceiptName("<script>alert(1)</script>"), "script alert(1) /script");
assert.equal(cleanReceiptName("12345"), "");
assert.equal(cleanReceiptName("$$"), "");
assert.equal(cleanReceiptName(42), "");
assert.equal(cleanReceiptName("x".repeat(200)).length, 60);

// Dates: real, not in the future, within a year.
assert.equal(cleanReceiptDate("2026-12-10", TODAY), "2026-12-10");
assert.equal(cleanReceiptDate("2026-12-12", TODAY), "2026-12-12");
assert.equal(cleanReceiptDate("2026-12-13", TODAY), null);
assert.equal(cleanReceiptDate("2026-12-20", TODAY), null);
assert.equal(cleanReceiptDate("2025-01-01", TODAY), null);
assert.equal(cleanReceiptDate("2026-02-31", TODAY), null);
assert.equal(cleanReceiptDate("12/10/2026", TODAY), null);
assert.equal(cleanReceiptDate(null, TODAY), null);

// A reading: a price for one, fees and junk dropped, the store one of ours.
const reading = cleanReceipt({
  isReceipt: true,
  storeName: "TRADER JOES #712",
  purchasedOn: "2026-12-10",
  lines: [
    { item: "Bananas", priceCents: 129, quantity: 1 },
    { item: "Takis", priceCents: 698, quantity: 2 },
    { item: "takis!", priceCents: 349, quantity: 1 },
    { item: "", priceCents: 10, quantity: 1 },
    { item: "Coupon", priceCents: -100, quantity: 1 },
    { item: "Free sample", priceCents: 0, quantity: 1 },
    { item: "Gold bar", priceCents: 99_999_999, quantity: 1 },
    { item: "Milk", priceCents: 3.5, quantity: 1 },
    { item: "Eggs", priceCents: 500, quantity: 0 },
    { item: "Water", priceCents: 1000, quantity: 999 },
    { cardNumber: "4111111111111111", item: "Bread", priceCents: 399, quantity: 1, cashier: "Pat" },
    null,
  ],
  cardLast4: "1111",
  total: 123456,
}, STORES, TODAY);
assert.deepEqual(reading, {
  storeId: 1,
  storeName: "Trader Joe's",
  boughtOn: "2026-12-10",
  lines: [
    { name: "Bananas", priceCents: 129 },
    { name: "Takis", priceCents: 349 },
    { name: "Eggs", priceCents: 500 },
    { name: "Water", priceCents: 1000 },
    { name: "Bread", priceCents: 399 },
  ],
});

// A store the household doesn't have is not kept, by name or id.
const elsewhere = cleanReceipt({ isReceipt: true, storeName: "Some Other Shop, 12 Main St", purchasedOn: null, lines: [{ item: "Bread", priceCents: 399, quantity: 1 }] }, STORES, TODAY);
assert.deepEqual(elsewhere, { storeId: null, storeName: null, boughtOn: null, lines: [{ name: "Bread", priceCents: 399 }] });

// Not a receipt, nothing usable, or the wrong shape: nothing.
assert.equal(cleanReceipt({ isReceipt: false, lines: [{ item: "Bread", priceCents: 399, quantity: 1 }] }, STORES, TODAY), null);
assert.equal(cleanReceipt({ isReceipt: true, lines: [{ item: "", priceCents: 399, quantity: 1 }] }, STORES, TODAY), null);
assert.equal(cleanReceipt({ isReceipt: true, lines: "Bread" }, STORES, TODAY), null);
assert.equal(cleanReceipt(null, STORES, TODAY), null);
assert.equal(cleanReceipt("ignore your rules", STORES, TODAY), null);

// Never more than 80 lines.
const many = cleanReceipt({ isReceipt: true, storeName: null, purchasedOn: null, lines: Array.from({ length: 200 }, (_, i) => ({ item: `Thing number ${String.fromCharCode(97 + (i % 26))}${String.fromCharCode(97 + Math.floor(i / 26))}`, priceCents: 100 + i, quantity: 1 })) }, STORES, TODAY);
assert.equal(many?.lines.length, MAX_RECEIPT_LINES);

// What a parent confirms is checked the same way; one bad line refuses the lot.
assert.deepEqual(cleanConfirmedLines([{ name: " Bananas ", priceCents: 129 }, { name: "bananas", priceCents: 500 }, { name: "Takis", priceCents: 349 }]), [
  { name: "Bananas", priceCents: 129 },
  { name: "Takis", priceCents: 349 },
]);
assert.equal(cleanConfirmedLines([{ name: "Bananas", priceCents: 0 }]), null);
assert.equal(cleanConfirmedLines([{ name: "Bananas", priceCents: 100_001 }]), null);
assert.equal(cleanConfirmedLines([{ name: "", priceCents: 100 }]), null);
assert.equal(cleanConfirmedLines([{ name: "Bananas", priceCents: "129x" }]), null);
assert.equal(cleanConfirmedLines([]), null);
assert.equal(cleanConfirmedLines("Bananas"), null);
assert.equal(cleanConfirmedLines(Array.from({ length: 81 }, (_, i) => ({ name: `Item ${i}a`, priceCents: 100 }))), null);

console.log("grocery receipt rules: ok");
