// What the wall screen's voice model can look up about the household on
// demand (the `household_info` tool in lib/voiceAi.ts), beyond what every
// request already carries. Read-only, and only what the wall screen may show
// to anyone standing in the kitchen: it has no sign-in.
//
// These are the formatters: they take loaded rows and keep only the named
// fields, so a column added to a query later can't leak by accident. The
// loaders (database, Hatch) are in lib/voiceHouseholdData.ts.
//
// Never here, and never to be added: babysitter info or contacts, door or
// alarm codes, people's phone numbers or addresses, adults' to-do lists or
// workouts (only the shared House projects list is read: titles, due dates,
// steps), cameras or Ring, accounts, logins, emails, money (wallets, a
// point's dollar value, prices) or anything in Settings. test:voice-lookups checks
// the topics and the loaders' imports.

import { routineClock, routineWindow, type RoutineDay } from "./routineWindowRules";

/** The topics the model may ask for. Adding one needs the owner's yes and a security review. */
export const VOICE_READ_TOPICS = [
  "grocery_list",
  "maintenance",
  "cookbook",
  "recipe",
  "cabin_stays",
  "notes",
  "hatch_alarms",
  "points",
  "routines",
  "projects",
  // The wall tablet's own battery temperature (lib/tabletHeat.ts); the owner asked for it, 2026-12-13.
  "tablet_battery",
  // The thermostat tiles' cached reading, read-only (lib/voiceThermostats.ts); AJ's yes, 2026-12-15.
  "thermostats",
  // The robot vacuum: state, battery, last cleaned and room names, never the map (lib/voiceVacuum.ts); AJ's ask, 2026-12-18.
  "vacuum",
] as const;
export type VoiceReadTopic = (typeof VOICE_READ_TOPICS)[number];

export function isVoiceReadTopic(value: unknown): value is VoiceReadTopic {
  return typeof value === "string" && (VOICE_READ_TOPICS as readonly string[]).includes(value);
}

/** Longest answer one read sends the model. */
export const VOICE_READ_MAX = 3_000;
export const GROCERY_ITEMS_MAX = 60;
export const COOKBOOK_TITLES_MAX = 80;
export const RECIPE_INGREDIENTS_MAX = 30;
export const RECIPE_STEPS_MAX = 20;
/** Maintenance due or overdue up to this many days ahead. */
export const MAINTENANCE_DAYS_AHEAD = 14;
/** Cabin stays starting or ending up to this many days ahead. */
export const CABIN_DAYS_AHEAD = 30;

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Outside text kept to one short line. */
export function oneLine(value: unknown, max = 80): string {
  if (typeof value !== "string") return "";
  return value.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").replace(/[<>]/g, "").replace(/\s+/g, " ").trim().slice(0, max);
}

/** "2026-12-19" → "Sat Dec 19" ("today"/"tomorrow" when it is). */
export function dayName(date: string, today: string): string {
  if (date === today) return "today";
  const d = new Date(`${date}T12:00:00Z`);
  if (Number.isNaN(d.getTime())) return date;
  const next = new Date(`${today}T12:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  if (d.toISOString().slice(0, 10) === next.toISOString().slice(0, 10)) return "tomorrow";
  return `${WEEKDAYS[d.getUTCDay()]} ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

function done(lines: string[]): string {
  const text = lines.join("\n");
  return text.length > VOICE_READ_MAX ? `${text.slice(0, VOICE_READ_MAX)}\n(more not shown)` : text;
}

// ---------------------------------------------------------------------------

export interface GroceryRow { name: string; quantity: string | null; list: string; store: string | null }

export function formatGroceryList(items: GroceryRow[]): string {
  if (items.length === 0) return "Grocery list: nothing on it.";
  const lines = [`Grocery list (${items.length} item${items.length === 1 ? "" : "s"} still to buy):`];
  for (const item of items.slice(0, GROCERY_ITEMS_MAX)) {
    const quantity = oneLine(item.quantity, 30);
    const store = oneLine(item.store, 40);
    lines.push(`- ${oneLine(item.name)}${quantity ? ` (${quantity})` : ""} [${oneLine(item.list, 40)}${store ? `, ${store}` : ""}]`);
  }
  if (items.length > GROCERY_ITEMS_MAX) lines.push(`- and ${items.length - GROCERY_ITEMS_MAX} more`);
  return done(lines);
}

export interface MaintenanceRow { title: string; dueDate: string | null; property: string | null }

export function formatMaintenance(rows: MaintenanceRow[], today: string): string {
  const dated = rows.filter(row => row.dueDate);
  if (dated.length === 0) return `Home maintenance: nothing due in the next ${MAINTENANCE_DAYS_AHEAD} days.`;
  const byProperty = new Map<string, MaintenanceRow[]>();
  for (const row of dated) {
    const key = oneLine(row.property, 40) || "Home";
    byProperty.set(key, [...(byProperty.get(key) ?? []), row]);
  }
  const lines = [`Home maintenance due or overdue (next ${MAINTENANCE_DAYS_AHEAD} days), by place:`];
  for (const [property, items] of byProperty) {
    lines.push(`${property}:`);
    for (const item of items.slice(0, 15)) {
      const due = item.dueDate!;
      lines.push(`- ${oneLine(item.title)}: ${due < today ? `overdue since ${dayName(due, today)}` : `due ${dayName(due, today)}`}`);
    }
  }
  return done(lines);
}

export function formatCookbook(titles: string[]): string {
  if (titles.length === 0) return "Cookbook: no recipes saved.";
  const kept = titles.slice(0, COOKBOOK_TITLES_MAX).map(title => oneLine(title, 60)).filter(Boolean);
  return done([`Cookbook recipes (${titles.length}): ${kept.join("; ")}${titles.length > COOKBOOK_TITLES_MAX ? "; and more" : ""}.`,
    "Ask for one by name for its ingredients and steps."]);
}

export interface RecipeRow {
  name: string;
  servings: number | null;
  prepMinutes: number | null;
  cookMinutes: number | null;
  ingredients: Array<{ name?: unknown; quantity?: unknown }>;
  steps: unknown[];
}

/** `asked` is what was asked for ("tonight's dinner" or a name), for the not-found line. */
export function formatRecipe(recipe: RecipeRow | null, asked: string, tonightsMeal: string | null): string {
  if (!recipe) {
    if (asked === "tonight") {
      return tonightsMeal
        ? `Tonight's dinner is "${oneLine(tonightsMeal)}", but there's no cookbook recipe with that name.`
        : "No dinner is planned for tonight.";
    }
    return `No cookbook recipe matches "${oneLine(asked, 60)}".`;
  }
  const lines = [`Recipe: ${oneLine(recipe.name)}${asked === "tonight" ? " (tonight's dinner)" : ""}.`];
  const facts = [
    recipe.servings ? `serves ${recipe.servings}` : "",
    recipe.prepMinutes ? `${recipe.prepMinutes} min prep` : "",
    recipe.cookMinutes ? `${recipe.cookMinutes} min cooking` : "",
  ].filter(Boolean);
  if (facts.length) lines.push(facts.join(", ") + ".");
  const ingredients = recipe.ingredients.slice(0, RECIPE_INGREDIENTS_MAX)
    .map(item => [oneLine(item.quantity, 30), oneLine(item.name, 80)].filter(Boolean).join(" "))
    .filter(Boolean);
  lines.push(ingredients.length ? `Ingredients: ${ingredients.join("; ")}.` : "Ingredients: none listed.");
  const steps = recipe.steps.filter((step): step is string => typeof step === "string" && step.trim() !== "").slice(0, RECIPE_STEPS_MAX);
  if (steps.length) {
    lines.push("Steps:");
    steps.forEach((step, index) => lines.push(`${index + 1}. ${oneLine(step, 240)}`));
  } else lines.push("Steps: none saved.");
  return done(lines);
}

export interface CabinStayRow { property: string | null; checkIn: string; checkOut: string; cleaned: boolean }

/** Guest arrivals and turnover cleanings only: dates, never guests or anything else from the booking. */
export function formatCabinStays(rows: CabinStayRow[], today: string): string {
  if (rows.length === 0) return `Rental guests: no stays in the next ${CABIN_DAYS_AHEAD} days.`;
  const lines = [`Rental guests (next ${CABIN_DAYS_AHEAD} days; dates only):`];
  for (const row of rows.slice(0, 20)) {
    const place = oneLine(row.property, 40) || "The rental";
    const arriving = row.checkIn >= today ? `guests arrive ${dayName(row.checkIn, today)}` : "guests are there now";
    const cleaning = row.cleaned ? "turnover cleaning done" : `turnover cleaning ${row.checkOut < today ? "overdue since" : "due"} ${dayName(row.checkOut, today)}`;
    lines.push(`- ${place}: ${arriving}, leave ${dayName(row.checkOut, today)}; ${cleaning}`);
  }
  return done(lines);
}

export interface NoteRow { text: string; authorName: string | null }

export function formatNotes(board: { enabled: boolean; notes: NoteRow[] }): string {
  if (!board.enabled) return "Notes: the wall screen's message board is switched off.";
  if (board.notes.length === 0) return "Notes on the wall screen: none.";
  return done(["Notes on the wall screen's message board:", ...board.notes.slice(0, 12)
    .map(note => `- ${oneLine(note.text)}${note.authorName ? ` (from ${oneLine(note.authorName, 30)})` : ""}`)]);
}

export interface HatchDeviceRow {
  name: string;
  alarms: Array<{ kind: "wake" | "bedtime"; name: string; enabled: boolean; wakeTime: string | null; days: string }>;
}

/** null = Hatch isn't connected; "unavailable" = Hatch didn't answer. */
export function formatHatchAlarms(devices: HatchDeviceRow[] | null | "unavailable"): string {
  if (devices === null) return "Hatch alarms: Hatch isn't connected.";
  if (devices === "unavailable") return "Hatch alarms: couldn't reach Hatch just now.";
  if (devices.length === 0) return "Hatch alarms: no devices.";
  const lines = ["Hatch alarms (wake-up and bedtime), by device:"];
  for (const device of devices.slice(0, 10)) {
    const alarms = device.alarms.slice(0, 10).map(alarm =>
      `${alarm.kind === "bedtime" ? "bedtime" : "wake"} ${oneLine(alarm.name, 30) || ""} ${alarm.wakeTime ?? "no time"} ${oneLine(alarm.days, 30)}${alarm.enabled ? "" : " (off)"}`.replace(/\s+/g, " ").trim());
    lines.push(`- ${oneLine(device.name, 40)}: ${alarms.length ? alarms.join("; ") : "no alarms"}`);
  }
  return done(lines);
}

export interface PointsRow {
  kids: Array<{ name: string; balance: number; available: number; goal: { title: string; cost: number } | null }>;
  rewards: Array<{ title: string; cost: number }>;
}

/** Points only: never a point's money value or wallets. */
export function formatPoints(points: PointsRow | null): string {
  if (!points || points.kids.length === 0) return "Stars (chore points): no kids' stars set up.";
  const lines = ["Kids' stars (chore points; always say \"stars\"):"];
  for (const kid of points.kids.slice(0, 12)) {
    const goal = kid.goal ? `; saving for ${oneLine(kid.goal.title, 50)} (${kid.goal.cost} stars, ${Math.max(0, kid.goal.cost - kid.available)} to go)` : "";
    lines.push(`- ${oneLine(kid.name, 30)}: ${kid.balance} stars${kid.available !== kid.balance ? ` (${kid.available} free to spend)` : ""}${goal}`);
  }
  if (points.rewards.length) lines.push(`Rewards: ${points.rewards.slice(0, 20).map(reward => `${oneLine(reward.title, 50)} (${reward.cost})`).join("; ")}.`);
  return done(lines);
}

export interface RoutineRow {
  name: string; kidName: string; startsAt: string; endsAt: string; finished: boolean;
  steps: Array<{ text: string; done: boolean }>;
  /** When it's open today if not its set window (a morning on a day off, or a Hatch wake-up opening it early). */
  when?: string;
}

export function formatRoutines(routines: RoutineRow[]): string {
  if (routines.length === 0) return "Routines today: none.";
  const lines = ["Kids' routines today:"];
  for (const routine of routines.slice(0, 20)) {
    const left = routine.steps.filter(step => !step.done).map(step => oneLine(step.text, 50));
    const state = routine.finished || left.length === 0 ? "finished" : `${routine.steps.length - left.length} of ${routine.steps.length} done; left: ${left.slice(0, 8).join(", ")}`;
    lines.push(`- ${oneLine(routine.kidName, 30)}'s ${oneLine(routine.name, 40)} (${routine.when ?? `${routine.startsAt}–${routine.endsAt}`}): ${state}`);
  }
  return done(lines);
}

/** Homie's words for when a routine is open today, when that isn't simply its set window. */
export function routineWhen(routine: { startsAt: string; endsAt: string; startedAt: string | null }, day: RoutineDay): { when?: string } {
  const window = routineWindow(routine, day);
  if (window.kind === "set") return {};
  const spans = window.spans.map(span => `${routineClock(span.start)}–${routineClock(span.end)}`).join(" and ");
  if (window.kind === "school") return window.spans[0]?.by === "hatch" ? { when: `${spans}, opened early by the Hatch wake-up` } : {};
  if (!spans) return { when: "no school today: not open yet; it opens with the first Hatch wake-up, or when a kid taps Start on the wall screen" };
  return { when: `no school today: open ${spans}` };
}

export interface SchoolRangeRow { kind: "off" | "late" | "early"; from: string; to: string; time: string | null }

/** The school calendar's days with no school, late starts and early releases after tomorrow, for the voice context ("is there school next Friday?"). */
export function formatSchoolAhead(ranges: SchoolRangeRow[], today: string): string | null {
  const parts = ranges.slice(0, 8).map(range => {
    const what = range.kind === "off" ? "no school" : range.kind === "late" ? "late start" : `early release${range.time ? ` at ${range.time}` : ""}`;
    const when = range.from === range.to ? dayName(range.from, today) : `${dayName(range.from, today)} to ${dayName(range.to, today)}`;
    return `${what} ${when}`;
  });
  return parts.length ? `Coming up: ${parts.join("; ")}. Any other weekday is a normal school day.` : "Coming up: normal school days.";
}

export interface ProjectRow { title: string; dueDate: string | null; steps: Array<{ text: string; done: boolean }> }

/**
 * The shared House projects list only (lib/houseProjects.ts): open projects'
 * titles, due dates and steps left. Never notes, owners or any other list.
 */
export function formatProjects(projects: { open: ProjectRow[]; doneCount: number }, today: string): string {
  if (projects.open.length === 0) {
    return projects.doneCount > 0 ? `House projects: none open (${projects.doneCount} done).` : "House projects: none.";
  }
  const lines = [`House projects still open (${projects.open.length}${projects.doneCount ? `; ${projects.doneCount} done` : ""}):`];
  for (const project of projects.open.slice(0, 15)) {
    const due = project.dueDate ? (project.dueDate < today ? `, overdue since ${dayName(project.dueDate, today)}` : `, due ${dayName(project.dueDate, today)}`) : "";
    const left = project.steps.filter(step => !step.done).map(step => oneLine(step.text, 60)).filter(Boolean);
    const steps = project.steps.length === 0 ? "no steps listed"
      : left.length === 0 ? `all ${project.steps.length} steps done`
      : `${project.steps.length - left.length} of ${project.steps.length} steps done; left: ${left.slice(0, 10).join(", ")}${left.length > 10 ? ` and ${left.length - 10} more` : ""}`;
    lines.push(`- ${oneLine(project.title)}${due}: ${steps}`);
  }
  return done(lines);
}
