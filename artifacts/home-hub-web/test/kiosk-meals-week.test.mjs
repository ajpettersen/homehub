// The Meals tab's week (src/lib/kioskMealsWeek.ts).
import assert from "node:assert/strict";
import { mealsWeek } from "../src/lib/kioskMealsWeek.ts";

const weekStart = "2026-12-14"; // Monday
const meals = [
  { id: "1", dayOfWeek: 1, mealType: "dinner", meal: "Tacos" },
  { id: "2", dayOfWeek: 2, mealType: "lunch", meal: "Leftover tacos" },
  { id: "3", dayOfWeek: 6, mealType: "breakfast", meal: "Pancakes" },
];
const menuWeek = [
  { label: "Brody", kind: "lunch", days: [{ date: "2026-12-14", items: ["Pizza", "Wrap"] }, { date: "2026-12-15", items: ["Nachos"] }, { date: "2026-12-16", items: ["Burger"] }] },
  { label: "Holden", kind: "lunch", days: [{ date: "2026-12-14", items: ["Pizza", "Wrap"] }, { date: "2026-12-16", items: ["Soup"] }] },
  { label: "Brody", kind: "breakfast", days: [{ date: "2026-12-14", items: ["Waffles", "Yogurt"] }] },
];
const week = mealsWeek({ weekStart, today: "2026-12-15", meals, menuWeek, isSchoolDay: date => date !== "2026-12-17" && date < "2026-12-19" });
const rows = day => week[day].rows.map(row => row.source === "plan" ? `${row.type}:${row.meal.meal}` : `${row.type}:school:${row.label ?? ""}:${row.text}`);

assert.equal(week.length, 7);
assert.deepEqual(week.map(day => day.past), [true, false, false, false, false, false, false]);
assert.equal(week[1].isToday, true);
assert.deepEqual(rows(0), ["breakfast:school::Waffles, Yogurt", "lunch:school::Pizza or Wrap", "dinner:Tacos"], "the same lunch on two menus shows once, unnamed");
assert.deepEqual(rows(1), ["lunch:Leftover tacos"], "a planned lunch wins over the school menu");
assert.deepEqual(rows(2), ["lunch:school:Brody:Burger", "lunch:school:Holden:Soup"], "different menus say whose");
assert.deepEqual(rows(3), [], "no school: planned meals only (an empty day)");
assert.deepEqual(rows(5), ["breakfast:Pancakes"], "weekend: planned only");
assert.deepEqual(rows(6), []);
assert.deepEqual(mealsWeek({ weekStart, today: "2026-12-15", meals: [], isSchoolDay: () => true })[0].rows, [], "older server, no menus");
console.log("kiosk meals week tests passed");
