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
  { label: "Brody", kind: "breakfast", days: [{ date: "2026-12-14", items: ["Waffles", "Yogurt"] }, { date: "2026-12-15", items: ["Bagel"] }, { date: "2026-12-16", items: ["Muffin"] }, { date: "2026-12-17", items: ["Toast"] }] },
  { label: "Holden", kind: "breakfast", days: [{ date: "2026-12-14", items: ["Waffles", "Yogurt"] }, { date: "2026-12-16", items: ["Cereal"] }] },
  // An older server's other menus are never shown.
  { label: "Brody", kind: "lunch", days: [{ date: "2026-12-14", items: ["Pizza"] }] },
];
const meals2 = [...meals, { id: "4", dayOfWeek: 2, mealType: "breakfast", meal: "Eggs" }];
const week = mealsWeek({ weekStart, today: "2026-12-15", meals: meals2, menuWeek, isSchoolDay: date => date !== "2026-12-17" && date < "2026-12-19" });
const rows = day => week[day].rows.map(row => row.source === "plan" ? `${row.type}:${row.meal.meal}` : `${row.type}:school:${row.label ?? ""}:${row.text}`);

assert.equal(week.length, 7);
assert.deepEqual(week.map(day => day.past), [true, false, false, false, false, false, false]);
assert.equal(week[1].isToday, true);
assert.deepEqual(rows(0), ["breakfast:school::Waffles, Yogurt", "dinner:Tacos"], "the same breakfast on two menus shows once, unnamed; no school lunch");
assert.deepEqual(rows(1), ["breakfast:Eggs", "lunch:Leftover tacos"], "a planned breakfast wins over the school menu; lunch is planned only");
assert.deepEqual(rows(2), ["breakfast:school:Brody:Muffin", "breakfast:school:Holden:Cereal"], "different menus say whose");
assert.deepEqual(rows(3), [], "no school: planned meals only (an empty day)");
assert.deepEqual(rows(5), ["breakfast:Pancakes"], "weekend: planned only");
assert.deepEqual(rows(6), []);
assert.deepEqual(mealsWeek({ weekStart, today: "2026-12-15", meals: [], isSchoolDay: () => true })[0].rows, [], "older server, no menus");
console.log("kiosk meals week tests passed");
