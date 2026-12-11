import assert from "node:assert/strict";
import { nutrisliceWeekUrl, nutrisliceWebUrl, parseNutrisliceUrl, parseNutrisliceWeek } from "../src/lib/schoolLunch";

// Links a parent might paste: the web menu (with or without a date), or the API itself.
const clearSprings = { district: "minnetonka", school: "clear-springs", menuType: "lunch" };
assert.deepEqual(parseNutrisliceUrl("https://minnetonka.nutrislice.com/menu/clear-springs/lunch"), clearSprings);
assert.deepEqual(parseNutrisliceUrl(" https://minnetonka.nutrislice.com/menu/clear-springs/lunch/2026-12-11 "), clearSprings);
assert.deepEqual(parseNutrisliceUrl("https://minnetonka.nutrislice.com/menu/clear-springs"), clearSprings);
assert.deepEqual(parseNutrisliceUrl("https://minnetonka.api.nutrislice.com/menu/api/weeks/school/clear-springs/menu-type/lunch/2026/12/06/"), clearSprings);
assert.equal(nutrisliceWebUrl(clearSprings), "https://minnetonka.nutrislice.com/menu/clear-springs/lunch");

// Never anything but Nutrislice's own https hosts.
for (const bad of [
  "http://minnetonka.nutrislice.com/menu/clear-springs/lunch",
  "https://nutrislice.com.evil.example/menu/clear-springs/lunch",
  "https://minnetonka.nutrislice.com.evil.example/menu/x/lunch",
  "https://evil.example/minnetonka.nutrislice.com/menu/x/lunch",
  "https://minnetonka.nutrislice.com:8443/menu/clear-springs/lunch",
  "https://user:pw@minnetonka.nutrislice.com/menu/clear-springs/lunch",
  "https://www.nutrislice.com/menu/clear-springs/lunch",
  "https://minnetonka.nutrislice.com/menu/../../admin/lunch",
  "https://minnetonka.nutrislice.com/",
  "https://minnetonka.nutrislice.com/menu/%E0%A4%A/lunch",
  "not a link",
  42,
]) assert.equal(parseNutrisliceUrl(bad), null, String(bad));

// Weeks start on Sunday: a Friday and the Sunday before ask for the same week.
assert.equal(nutrisliceWeekUrl(clearSprings, "2026-12-11"),
  "https://minnetonka.api.nutrislice.com/menu/api/weeks/school/clear-springs/menu-type/lunch/2026/12/06/?format=json");
assert.equal(nutrisliceWeekUrl(clearSprings, "2026-12-06"), nutrisliceWeekUrl(clearSprings, "2026-12-11"));
assert.notEqual(nutrisliceWeekUrl(clearSprings, "2026-12-13"), nutrisliceWeekUrl(clearSprings, "2026-12-12"));

// Trimmed from Minnetonka's real Clear Springs week (2026-12-06).
const food = (name: string, category: string) => ({ is_section_title: false, is_holiday: false, text: "", category, food: { name, food_category: category } });
const section = { is_section_title: true, is_holiday: false, text: "", category: "", food: null };
const on = { is_section_title: false, is_holiday: false, text: "on", category: "", food: null };
const days = parseNutrisliceWeek({
  days: [
    { date: "2026-12-06", menu_items: [] },
    { date: "2026-12-11", menu_items: [
      section, food("Beef Hot Dog", "entree"), on, food("Hot Dog Bun", "grain"), food("Veggie Dog", "entree"), on, food("Hot Dog Bun", "grain"),
      section, food("French Fries", "vegetable"), food("Steamed Green Beans", "vegetable"), food("Fruit Choice", "fruit"),
      section, food("Skim Milk", "beverage"), food("1% Milk", "beverage"),
      section, food("Ketchup", "condiment"),
    ] },
    { date: "2026-12-24", menu_items: [{ is_section_title: false, is_holiday: true, text: "No School - Winter Break", category: "", food: null }] },
    { date: "bad", menu_items: [] },
  ],
});
assert.deepEqual(days, [
  { date: "2026-12-06", entrees: [], sides: [], note: null },
  { date: "2026-12-11", entrees: ["Beef Hot Dog", "Veggie Dog"], sides: ["French Fries", "Steamed Green Beans", "Fruit Choice"], note: null },
  { date: "2026-12-24", entrees: [], sides: [], note: "No School - Winter Break" },
]);
assert.throws(() => parseNutrisliceWeek({ nope: true }));
assert.throws(() => parseNutrisliceWeek(null));

console.log("school-lunch tests passed");
