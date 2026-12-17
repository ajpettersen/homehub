import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { breakfastItems, breakfastMenuOf, breakfastMenusToRead, isBreakfastMenu, nutrisliceWeekUrl, nutrisliceWebUrl, parseNutrisliceUrl, parseNutrisliceWeek } from "../src/lib/schoolMenus";
import { parseVoiceCommand } from "../src/lib/voiceCommands";

// Links a parent might paste: the web menu (with or without a date), or the API itself.
const clearSprings = { district: "minnetonka", school: "clear-springs", menuType: "breakfast" };
assert.deepEqual(parseNutrisliceUrl("https://minnetonka.nutrislice.com/menu/clear-springs/breakfast"), clearSprings);
assert.deepEqual(parseNutrisliceUrl(" https://minnetonka.nutrislice.com/menu/clear-springs/breakfast/2026-12-11 "), clearSprings);
assert.deepEqual(parseNutrisliceUrl("https://minnetonka.nutrislice.com/menu/clear-springs"), clearSprings, "no menu named: the school's breakfast");
assert.deepEqual(parseNutrisliceUrl("https://minnetonka.api.nutrislice.com/menu/api/weeks/school/clear-springs/menu-type/breakfast/2026/12/13/"), clearSprings);
assert.equal(nutrisliceWebUrl(clearSprings), "https://minnetonka.nutrislice.com/menu/clear-springs/breakfast");

// Any of the school's other menus (production keeps the school's lunch link) stands for the school: its breakfast is read.
const stored = parseNutrisliceUrl("https://minnetonka.nutrislice.com/menu/clear-springs/lunch")!;
assert.equal(isBreakfastMenu(stored), false);
assert.deepEqual(breakfastMenuOf(stored), clearSprings);
assert.deepEqual(breakfastMenuOf(parseNutrisliceUrl("https://minnetonka.nutrislice.com/menu/clear-springs/breakfast-2")!).menuType, "breakfast-2", "a breakfast link is kept as it is");

// Never anything but Nutrislice's own https hosts.
for (const bad of [
  "http://minnetonka.nutrislice.com/menu/clear-springs/breakfast",
  "https://nutrislice.com.evil.example/menu/clear-springs/breakfast",
  "https://minnetonka.nutrislice.com.evil.example/menu/x/breakfast",
  "https://evil.example/minnetonka.nutrislice.com/menu/x/breakfast",
  "https://minnetonka.nutrislice.com:8443/menu/clear-springs/breakfast",
  "https://user:pw@minnetonka.nutrislice.com/menu/clear-springs/breakfast",
  "https://www.nutrislice.com/menu/clear-springs/breakfast",
  "https://minnetonka.nutrislice.com/menu/../../admin/breakfast",
  "https://minnetonka.nutrislice.com/",
  "https://minnetonka.nutrislice.com/menu/%E0%A4%A/breakfast",
  "not a link",
  42,
]) assert.equal(parseNutrisliceUrl(bad), null, String(bad));

// Weeks start on Sunday: a Friday and the Sunday before ask for the same week.
assert.equal(nutrisliceWeekUrl(clearSprings, "2026-12-11"),
  "https://minnetonka.api.nutrislice.com/menu/api/weeks/school/clear-springs/menu-type/breakfast/2026/12/06/?format=json");
assert.equal(nutrisliceWeekUrl(clearSprings, "2026-12-06"), nutrisliceWeekUrl(clearSprings, "2026-12-11"));
assert.notEqual(nutrisliceWeekUrl(clearSprings, "2026-12-13"), nutrisliceWeekUrl(clearSprings, "2026-12-12"));

// The item parser (shapes from Minnetonka's real weeks): entrees, other foods, a holiday note, "on" joining a bun to its item.
const food = (name: string, category: string) => ({ is_section_title: false, is_holiday: false, text: "", category, food: { name, food_category: category } });
const section = { is_section_title: true, is_holiday: false, text: "", category: "", food: null };
const on = { is_section_title: false, is_holiday: false, text: "on", category: "", food: null };
const days = parseNutrisliceWeek({
  days: [
    { date: "2026-12-06", menu_items: [] },
    { date: "2026-12-11", menu_items: [
      section, food("Breakfast Sausage", "entree"), on, food("Pancake", "grain"),
      section, food("Fresh Apple Slices", "fruit"), food("Cheese Stick", "other"),
      section, food("Skim Milk", "beverage"), food("1% Milk", "beverage"),
    ] },
    { date: "2026-12-24", menu_items: [{ is_section_title: false, is_holiday: true, text: "No School - Winter Break", category: "", food: null }] },
    { date: "bad", menu_items: [] },
  ],
});
assert.deepEqual(days, [
  { date: "2026-12-06", entrees: [], sides: [], note: null },
  { date: "2026-12-11", entrees: ["Breakfast Sausage"], sides: ["Fresh Apple Slices", "Cheese Stick"], note: null },
  { date: "2026-12-24", entrees: [], sides: [], note: "No School - Winter Break" },
]);
assert.throws(() => parseNutrisliceWeek({ nope: true }));
assert.throws(() => parseNutrisliceWeek(null));
// Breakfast menus are mostly sides: the main item when there is one, else the first foods.
assert.deepEqual(breakfastItems(days[1], 3), ["Breakfast Sausage"]);
assert.deepEqual(breakfastItems({ date: "x", entrees: [], sides: ["a", "b", "c", "d"], note: null }, 3), ["a", "b", "c"]);
assert.deepEqual(breakfastItems(undefined, 3), []);

// A stored copy of Nutrislice's real public breakfast week (trimmed to the fields read), never a live call.
const realWeek = parseNutrisliceWeek(JSON.parse(readFileSync(path.resolve(process.cwd(), "test/fixtures/nutrislice-clear-springs-breakfast-2026-12-13.json"), "utf8")));
assert.deepEqual(realWeek.map(day => day.date), ["2026-12-13", "2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19"]);
assert.deepEqual(breakfastItems(realWeek[0], 3), [], "Sunday: no school, no breakfast");
assert.deepEqual(breakfastItems(realWeek[6], 3), [], "Saturday: no school, no breakfast");
assert.deepEqual(breakfastItems(realWeek[1], 3), ["Cheese Stick", "Pancake Wrapped Breakfast Sausage", "Fresh Apple Slices"]);
assert.deepEqual(breakfastItems(realWeek[3], 4), ["Cheese Stick", "Pancake Bites", "Fresh Apple Slices", "Mini Fruit Bars"]);
assert(!realWeek.some(day => day.sides.includes("Skim Milk")), "milk isn't a food worth listing");

// One breakfast menu per school: a parent's breakfast link wins; any other stored link gives its school's breakfast.
assert.deepEqual(breakfastMenusToRead([
  { label: "Brody", url: "https://minnetonka.nutrislice.com/menu/clear-springs/lunch" },
  { label: "Holden", url: "https://minnetonka.nutrislice.com/menu/mme/lunch" },
  { label: "Brody", url: "https://minnetonka.nutrislice.com/menu/clear-springs/breakfast-2" },
  { label: "Bad", url: "https://evil.example.com/menu/a/breakfast" },
]), [
  { label: "Brody", url: "https://minnetonka.nutrislice.com/menu/clear-springs/breakfast-2" },
  { label: "Holden", url: "https://minnetonka.nutrislice.com/menu/mme/breakfast" },
]);
assert.deepEqual(breakfastMenusToRead([{ label: "Kids", url: "https://minnetonka.nutrislice.com/menu/clear-springs/lunch" }]), [
  { label: "Kids", url: "https://minnetonka.nutrislice.com/menu/clear-springs/breakfast" },
], "production's one stored lunch link reads as the school's breakfast");
assert.deepEqual(breakfastMenusToRead([]), []);

// Voice has no school-menu answer any more: "lunch" is the family's own meal plan.
assert.equal((parseVoiceCommand("what's for lunch today") as { topic?: string }).topic, "meals");
for (const said of ["what's for lunch at school", "what's the school lunch today", "what's for hot lunch"]) {
  const action = parseVoiceCommand(said) as { topic?: string };
  assert.notEqual(action.topic, "school_lunch" as string, said);
}

console.log("school-menus tests passed");
