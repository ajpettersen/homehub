// ── The Meals tab's week (wall screen) ──────────────────────────────────────
//
// What each day of the week shows (AJ, 2026-12-15):
//   - a meal row only when it has something; an empty day is one calm line;
//   - breakfast: the planned one, else on school days the school breakfast menu;
//   - lunch: the planned one, else on school days the school lunch menu
//     (one shared menu once; a menu named for one kid says whose);
//   - dinner: planned meals only;
//   - non-school days: planned meals only;
//   - past days stay, dimmed (the screen draws that from `past`).
// Pure, for test/kiosk-meals-week.test.mjs.

export interface MealLike { id: string; dayOfWeek: number; mealType: string; meal: string; hasRecipe?: boolean }
export interface MenuWeekLike { label: string; kind: "lunch" | "breakfast"; days: Array<{ date: string; items: string[] }> }

export type MealRow<M extends MealLike = MealLike> =
  | { key: string; type: "breakfast" | "lunch" | "dinner"; source: "plan"; meal: M }
  | { key: string; type: "breakfast" | "lunch"; source: "school"; label: string | null; text: string };

export interface MealDay<M extends MealLike = MealLike> {
  date: string;
  dayOfWeek: number;
  isToday: boolean;
  past: boolean;
  rows: MealRow<M>[];
}

export const MEAL_TYPES = ["breakfast", "lunch", "dinner"] as const;

function addDays(dateOnly: string, days: number): string {
  const date = new Date(`${dateOnly}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** "Pizza or Tacos", "Waffles, Yogurt". */
function menuText(kind: "lunch" | "breakfast", items: string[]): string {
  return kind === "lunch" ? items.join(" or ") : items.join(", ");
}

function schoolRows(menus: MenuWeekLike[], kind: "lunch" | "breakfast", date: string): MealRow[] {
  const found = menus.filter(menu => menu.kind === kind).flatMap(menu => {
    const day = menu.days.find(entry => entry.date === date);
    return day && day.items.length ? [{ label: menu.label, text: menuText(kind, day.items) }] : [];
  });
  // The same food on several kids' menus shows once; a lone menu needs no name.
  const byText = new Map<string, string[]>();
  for (const entry of found) byText.set(entry.text, [...(byText.get(entry.text) ?? []), entry.label]);
  const many = byText.size > 1;
  return [...byText.entries()].map(([text, labels], index) => ({
    key: `${kind}:school:${index}`, type: kind, source: "school" as const,
    label: many ? labels.join(" & ") : null, text,
  }));
}

/** The week, Monday first. */
export function mealsWeek<M extends MealLike>(input: {
  weekStart: string;
  today: string;
  meals: M[];
  isSchoolDay: (date: string) => boolean;
  menuWeek?: MenuWeekLike[];
}): MealDay<M>[] {
  const menus = input.menuWeek ?? [];
  return [0, 1, 2, 3, 4, 5, 6].map(offset => {
    const date = addDays(input.weekStart, offset);
    const dayOfWeek = new Date(`${date}T12:00:00Z`).getUTCDay();
    const school = input.isSchoolDay(date);
    const rows: MealRow<M>[] = [];
    for (const type of MEAL_TYPES) {
      const planned = input.meals.filter(meal => meal.dayOfWeek === dayOfWeek && meal.mealType === type);
      if (planned.length) {
        for (const meal of planned) rows.push({ key: `${type}:${meal.id}`, type, source: "plan", meal });
      } else if (school && type !== "dinner") {
        rows.push(...schoolRows(menus, type, date) as MealRow<M>[]);
      }
    }
    return { date, dayOfWeek, isToday: date === input.today, past: date < input.today, rows };
  });
}
