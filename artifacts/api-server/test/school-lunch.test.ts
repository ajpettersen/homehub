import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { breakfastMenusToRead, isBreakfastMenu, lunchMenuOf, lunchWeekKind, nutrisliceWeekUrl, nutrisliceWebUrl, parseNutrisliceUrl, parseNutrisliceWeek, type ScreenLunch } from "../src/lib/schoolLunch";
import { schoolLunchReply, schoolLunchVoiceLines } from "../src/lib/voiceSchoolLunch";
import { parseVoiceCommand, voiceNeedsAi } from "../src/lib/voiceCommands";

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

// A stored copy of Nutrislice's real public week (trimmed to the fields read), never a live call.
const realWeek = parseNutrisliceWeek(JSON.parse(readFileSync(path.resolve(process.cwd(), "test/fixtures/nutrislice-clear-springs-2026-12-06.json"), "utf8")));
assert.deepEqual(realWeek.map(day => day.date), ["2026-12-06", "2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12"]);
assert.deepEqual(realWeek[0].entrees, [], "Sunday: no school, no lunch");
assert.deepEqual(realWeek[6].entrees, [], "Saturday: no school, no lunch");
assert.deepEqual(realWeek[2].entrees, ["Zoo Crew Chicken Nuggets", "Plant-Based Kickin' Nuggets"]);
assert.deepEqual(realWeek[4].entrees, ["Cheese Tortellini"]);
assert.deepEqual(realWeek[5].entrees, ["Beef Hot Dog", "Veggie Dog"], "the buns after \"on\" aren't entrees");
assert(!realWeek[5].sides.includes("Hot Dog Bun"), "nor sides");
assert(realWeek[3].entrees.includes("Pizzaioli Cheese Pizza"));

// A breakfast menu (the owner pasted one): grain, fruit and "other", no entree category.
{
  const breakfastLink = parseNutrisliceUrl("https://minnetonka.nutrislice.com/menu/clear-springs/breakfast");
  assert.deepEqual(breakfastLink, { district: "minnetonka", school: "clear-springs", menuType: "breakfast" });
  assert.equal(nutrisliceWebUrl(lunchMenuOf(breakfastLink!)), "https://minnetonka.nutrislice.com/menu/clear-springs/lunch", "the same school's lunch menu");
  const item = (name: string, category: string) => ({ food: { name, food_category: category } });
  const breakfast = parseNutrisliceWeek({ days: [
    { date: "2026-12-13", menu_items: [] },
    { date: "2026-12-14", menu_items: [item("Cinnamon Toast Crunch", "grain"), item("Apple Juice", "fruit"), item("String Cheese", "other")] },
    { date: "2026-12-15", menu_items: [item("Mini Pancakes", "grain"), item("Banana", "fruit")] },
  ] });
  assert.deepEqual(breakfast.map(day => day.entrees.length), [0, 0, 0], "no main dishes on a breakfast menu");
  assert.equal(lunchWeekKind(breakfast), "no_mains", "read, but no main dishes: not the same as no lunch this week");
  assert.equal(lunchWeekKind(breakfast.slice(0, 1)), "empty", "nothing at all this week");
}
assert.equal(lunchWeekKind(realWeek), "mains");

// Voice: "what's for lunch at school" is school lunch, not the family's meal plan.
for (const said of ["what's for lunch at school", "what's the school lunch today", "what's for hot lunch", "what's school lunch tomorrow", "what's Brody having for lunch at school"]) {
  const action = parseVoiceCommand(said);
  assert.equal(action.type === "read" && action.topic, "school_lunch", said);
}
assert.equal((parseVoiceCommand("what's school lunch tomorrow") as { day?: string }).day, "tomorrow");
assert.equal((parseVoiceCommand("what's for lunch today") as { topic?: string }).topic, "meals", "the family's own lunch stays the meal plan");
assert.equal((parseVoiceCommand("is it hot outside") as { topic?: string }).topic, "weather");
assert.equal(voiceNeedsAi(parseVoiceCommand("what's for lunch at school"), "what's for lunch at school"), false, "the plain question is answered for free");
assert.equal(voiceNeedsAi(parseVoiceCommand("what's school lunch tomorrow"), "what's school lunch tomorrow"), false);
assert.equal(voiceNeedsAi(parseVoiceCommand("is school lunch healthy"), "is school lunch healthy"), true, "anything more goes to the AI, which sees the menu");

const day = (date: string, entrees: string[]) => ({ date, entrees, sides: [], note: null });
const brody: ScreenLunch = { label: "Brody", status: "ok", today: realWeek[2], tomorrow: realWeek[3] };
const liam: ScreenLunch = { label: "Liam", status: "ok", today: day("2026-12-08", ["Cheese Pizza"]), tomorrow: null };
assert.equal(schoolLunchReply(null, "today"), "School lunch isn't set up on this screen yet. A parent can add the menu in Settings.");
assert.equal(schoolLunchReply([brody], "today"), "Brody's lunch today is Zoo Crew Chicken Nuggets or Plant-Based Kickin' Nuggets.");
assert.equal(schoolLunchReply([brody], "tomorrow"), "Brody's lunch tomorrow is Skipper Bento, Pizzaioli Beef Pepperoni Pizza or Pizzaioli Cheese Pizza.", "at most three dishes are said");
assert.equal(schoolLunchReply([brody, liam], "today"), "School lunch today: Brody, Zoo Crew Chicken Nuggets or Plant-Based Kickin' Nuggets; Liam, Cheese Pizza.");
assert.equal(schoolLunchReply([brody, liam], "today", "what's liam's school lunch"), "Liam's lunch today is Cheese Pizza.");
assert.equal(schoolLunchReply([brody, { ...liam, today: realWeek[2] }], "today"), "School lunch today is Zoo Crew Chicken Nuggets or Plant-Based Kickin' Nuggets.", "the same menu is said once");
assert.equal(schoolLunchReply([liam], "tomorrow"), "There's no school lunch on the menu tomorrow.");
assert.equal(schoolLunchReply([{ ...brody, status: "failed" }], "today"), "Sorry, I couldn't get the school lunch menu just now.");
assert.equal(schoolLunchReply([{ ...brody, status: "pending" }], "today"), "The school lunch menu is still loading. Ask me again in a moment.");
assert.deepEqual(schoolLunchVoiceLines([liam, { ...brody, status: "failed" }]), [
  "Liam: today Cheese Pizza; tomorrow no school lunch",
  "Brody: menu not available right now",
]);
assert.deepEqual(schoolLunchVoiceLines(null), []);

// Breakfast links (Settings → School, next to lunch): told apart by the link; a school with its own breakfast link isn't guessed.
assert.equal(isBreakfastMenu(parseNutrisliceUrl("https://minnetonka.nutrislice.com/menu/clear-springs/breakfast")!), true);
assert.equal(isBreakfastMenu(parseNutrisliceUrl("https://minnetonka.nutrislice.com/menu/clear-springs/grab-n-go-breakfast")!), true);
assert.equal(isBreakfastMenu(parseNutrisliceUrl("https://minnetonka.nutrislice.com/menu/clear-springs/lunch")!), false);
assert.deepEqual(breakfastMenusToRead(
  [{ label: "Brody", url: "https://minnetonka.nutrislice.com/menu/clear-springs/lunch" }, { label: "Holden", url: "https://minnetonka.nutrislice.com/menu/mme/lunch" }],
  [{ label: "Brody", url: "https://minnetonka.nutrislice.com/menu/clear-springs/breakfast-2" }, { label: "Bad", url: "https://minnetonka.nutrislice.com/menu/clear-springs/lunch" }],
), [
  { label: "Brody", url: "https://minnetonka.nutrislice.com/menu/clear-springs/breakfast-2" },
  { label: "Holden", url: "https://minnetonka.nutrislice.com/menu/mme/breakfast" },
]);
assert.deepEqual(breakfastMenusToRead([], [{ label: "x", url: "https://evil.example.com/menu/a/breakfast" }]), [], "only Nutrislice links");

console.log("school-lunch tests passed");
