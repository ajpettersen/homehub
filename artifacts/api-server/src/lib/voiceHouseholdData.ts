// Loads what the wall screen's voice model asks for with `household_info`
// (lib/voiceAi.ts), for the paired screen's own household only, and hands it
// to the formatters in lib/voiceHouseholdReads.ts. Every query names its
// columns: nothing here selects a whole row. See voiceHouseholdReads.ts for
// what must never be added; test:voice-lookups checks this file's imports.

import {
  db,
  groceryItemsTable,
  groceryListsTable,
  householdStoresTable,
  maintenanceTasksTable,
  mealPlansTable,
  propertiesTable,
  recipesTable,
  rentalStaysTable,
} from "@workspace/db";
import { and, asc, eq, gte, inArray, isNull, lte, ne, or, sql } from "drizzle-orm";
import type { KioskScope } from "./kioskAccess";
import { addMaintenanceDays } from "./maintenanceDates";
import { screenBoard } from "./kioskNotes";
import { kioskPoints } from "./chorePoints";
import { kioskRoutines } from "./kidRoutines";
import { loadHatchAccount } from "./hatchCredentials";
import { loadHatchLightOwners } from "./hatchLightOwners";
import { getHatchSnapshot, hatchFailuresOnly } from "./hatchClient";
import { logger } from "./logger";
import { houseProjectsForVoice } from "./houseProjects";
import { getTabletHeat } from "./tabletHeatStore";
import { formatTabletHeat } from "./tabletHeat";
import { kioskThermostats } from "./thermostatAlerts";
import { formatThermostats } from "./voiceThermostats";
import { readVacuumsWithin } from "./vacuums";
import { formatVacuums } from "./voiceVacuum";
import { snowOrColdToday } from "./routineWeather";
import { routineHatchWake, routineSchoolDay } from "./routineDay";
import { isMorningRoutine } from "./routineWindowRules";
import {
  CABIN_DAYS_AHEAD,
  COOKBOOK_TITLES_MAX,
  GROCERY_ITEMS_MAX,
  MAINTENANCE_DAYS_AHEAD,
  formatCabinStays,
  formatCookbook,
  formatGroceryList,
  formatHatchAlarms,
  formatMaintenance,
  formatNotes,
  formatPoints,
  formatProjects,
  formatRecipe,
  formatRoutines,
  routineWhen,
  type VoiceReadTopic,
} from "./voiceHouseholdReads";

/** Hatch's cloud can be slow; the answer goes without rather than wait. */
const HATCH_WAIT_MS = 3_000;

function within<T, F>(work: Promise<T>, ms: number, fallback: F): Promise<T | F> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<F>(resolve => { timer = setTimeout(() => resolve(fallback), ms); timer.unref?.(); });
  work.catch(() => undefined);
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/** `like` pattern for a name, with its own wildcards escaped. */
function likePattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, char => `\\${char}`)}%`;
}

function mondayOf(dateOnly: string): string {
  const day = new Date(`${dateOnly}T00:00:00Z`).getUTCDay();
  return addMaintenanceDays(dateOnly, day === 0 ? -6 : 1 - day);
}

async function groceryList(scope: KioskScope) {
  if (scope.propertyIds.length === 0) return formatGroceryList([]);
  const rows = await db.select({
    name: groceryItemsTable.name,
    quantity: groceryItemsTable.quantity,
    list: groceryListsTable.name,
    store: householdStoresTable.name,
  }).from(groceryItemsTable)
    .innerJoin(groceryListsTable, eq(groceryItemsTable.listId, groceryListsTable.id))
    .leftJoin(householdStoresTable, eq(householdStoresTable.id, sql`coalesce(${groceryItemsTable.storeId}, ${groceryListsTable.storeId})`))
    .where(and(inArray(groceryListsTable.propertyId, scope.propertyIds), eq(groceryItemsTable.checked, false)))
    .orderBy(asc(groceryListsTable.id), asc(groceryItemsTable.id))
    .limit(GROCERY_ITEMS_MAX + 40);
  return formatGroceryList(rows);
}

async function maintenance(scope: KioskScope, today: string) {
  if (scope.propertyIds.length === 0) return formatMaintenance([], today);
  const rows = await db.select({
    title: maintenanceTasksTable.title,
    dueDate: maintenanceTasksTable.nextDueDate,
    property: propertiesTable.name,
  }).from(maintenanceTasksTable)
    .leftJoin(propertiesTable, eq(maintenanceTasksTable.propertyId, propertiesTable.id))
    .where(and(
      inArray(maintenanceTasksTable.propertyId, scope.propertyIds),
      lte(maintenanceTasksTable.nextDueDate, addMaintenanceDays(today, MAINTENANCE_DAYS_AHEAD)),
      // The same rule as the wall screen's summary: a finished one-off is gone.
      or(ne(maintenanceTasksTable.scheduleType, "one-time"), eq(maintenanceTasksTable.isCompleted, false)),
    ))
    .orderBy(asc(maintenanceTasksTable.nextDueDate))
    .limit(40);
  return formatMaintenance(rows, today);
}

async function cookbook(scope: KioskScope) {
  if (scope.propertyIds.length === 0) return formatCookbook([]);
  const rows = await db.select({ name: recipesTable.name }).from(recipesTable)
    .where(inArray(recipesTable.propertyId, scope.propertyIds))
    .orderBy(asc(recipesTable.name))
    .limit(COOKBOOK_TITLES_MAX + 1);
  return formatCookbook(rows.map(row => row.name));
}

const RECIPE_COLUMNS = {
  name: recipesTable.name,
  servings: recipesTable.servings,
  prepMinutes: recipesTable.prepMinutes,
  cookMinutes: recipesTable.cookMinutes,
  ingredients: recipesTable.ingredients,
  steps: recipesTable.instructions,
};

/** Tonight's planned dinner (or a recipe by name): ingredients and steps, never notes, ratings or the source link. */
async function recipe(scope: KioskScope, today: string, name: string | null) {
  const asked = name?.trim() ? name.trim().slice(0, 80) : "tonight";
  if (scope.propertyIds.length === 0) return formatRecipe(null, asked, null);
  let wanted = asked;
  let tonightsMeal: string | null = null;
  if (asked === "tonight" || /^(?:tonight'?s?|dinner|tonight'?s dinner|today'?s dinner)$/i.test(asked)) {
    const dayOfWeek = new Date(`${today}T12:00:00Z`).getUTCDay();
    const [meal] = await db.select({ meal: mealPlansTable.meal }).from(mealPlansTable)
      .where(and(
        inArray(mealPlansTable.propertyId, scope.propertyIds),
        eq(mealPlansTable.weekStart, mondayOf(today)),
        eq(mealPlansTable.dayOfWeek, dayOfWeek),
        eq(mealPlansTable.mealType, "dinner"),
      ))
      .limit(1);
    if (!meal) return formatRecipe(null, "tonight", null);
    tonightsMeal = meal.meal;
    wanted = meal.meal;
  }
  const key = wanted.trim().toLowerCase();
  const inScope = inArray(recipesTable.propertyId, scope.propertyIds);
  const [exact] = await db.select(RECIPE_COLUMNS).from(recipesTable)
    .where(and(inScope, eq(sql`lower(btrim(${recipesTable.name}))`, key))).limit(1);
  const found = exact ?? (await db.select(RECIPE_COLUMNS).from(recipesTable)
    .where(and(inScope, sql`${recipesTable.name} ilike ${likePattern(key)}`))
    .orderBy(sql`length(${recipesTable.name})`).limit(1))[0];
  return formatRecipe(found ? { ...found, ingredients: found.ingredients ?? [], steps: found.steps ?? [] } : null, tonightsMeal ? "tonight" : asked, tonightsMeal);
}

/** Rental guests: reserved stays' dates and whether the turnover cleaning is done. Never who cleaned, the checklist or the booking. */
async function cabinStays(scope: KioskScope, today: string) {
  if (scope.propertyIds.length === 0) return formatCabinStays([], today);
  const rows = await db.select({
    property: propertiesTable.name,
    checkIn: rentalStaysTable.checkIn,
    checkOut: rentalStaysTable.checkOut,
    cleanedAt: rentalStaysTable.cleanedAt,
  }).from(rentalStaysTable)
    .leftJoin(propertiesTable, eq(rentalStaysTable.propertyId, propertiesTable.id))
    .where(and(
      eq(rentalStaysTable.householdId, scope.householdId),
      inArray(rentalStaysTable.propertyId, scope.propertyIds),
      eq(rentalStaysTable.kind, "reserved"),
      isNull(rentalStaysTable.cancelledAt),
      // Still to clean (or cleaned in the last week), and starting within the window.
      gte(rentalStaysTable.checkOut, addMaintenanceDays(today, -7)),
      lte(rentalStaysTable.checkIn, addMaintenanceDays(today, CABIN_DAYS_AHEAD)),
    ))
    .orderBy(asc(rentalStaysTable.checkIn))
    .limit(20);
  const current = rows.filter(row => row.checkOut >= today || row.cleanedAt === null);
  return formatCabinStays(current.map(row => ({ property: row.property, checkIn: row.checkIn, checkOut: row.checkOut, cleaned: row.cleanedAt !== null })), today);
}

async function hatchAlarms(scope: KioskScope) {
  const found = await loadHatchAccount(scope.householdId).catch(() => null);
  if (!found) return formatHatchAlarms(null);
  const snapshot = await within(getHatchSnapshot(found.account, hatchFailuresOnly(logger)), HATCH_WAIT_MS, null).catch(() => null);
  if (!snapshot) return formatHatchAlarms("unavailable");
  // Whose light, when a parent said (Kids → Alarms): "Daphne's light" reads better than "My Restore".
  const owners = await loadHatchLightOwners(scope.householdId).catch(() => new Map<string, { name: string }>());
  return formatHatchAlarms(snapshot.devices.map(device => ({
    name: owners.get(device.id) ? `${owners.get(device.id)!.name.trim().split(/\s+/)[0]}'s light` : device.name,
    alarms: device.alarms.map(alarm => ({ kind: alarm.kind, name: alarm.name, enabled: alarm.enabled, wakeTime: alarm.wakeTime, days: alarm.days })),
  })));
}

/**
 * Reads one topic for the voice model. Throws on a database problem (the
 * caller tells the model it couldn't be read); a migration that isn't
 * applied yet reads as nothing there.
 */
export async function readHouseholdTopic(scope: KioskScope, topic: VoiceReadTopic, name: string | null, today: string, timeZone?: string | null): Promise<string> {
  switch (topic) {
    case "grocery_list": return groceryList(scope);
    case "maintenance": return maintenance(scope, today);
    case "cookbook": return cookbook(scope);
    case "recipe": return recipe(scope, today, name);
    // Rental guests' dates only while a parent allows it (Settings → Voice; on unless turned off).
    case "cabin_stays": return cabinStays(scope, today);
    case "notes": return formatNotes(await screenBoard(scope.householdId));
    case "hatch_alarms": return hatchAlarms(scope);
    case "points": {
      const points = await kioskPoints(scope.householdId);
      return formatPoints({
        kids: points.kids.map(kid => ({ name: kid.name, balance: kid.balance, available: kid.available, goal: kid.goal ? { title: kid.goal.title, cost: kid.goal.cost } : null })),
        rewards: points.rewards.map(reward => ({ title: reward.title, cost: reward.cost })),
      });
    }
    // The shared House projects list only, never anyone's own lists or notes.
    case "projects": return formatProjects(await houseProjectsForVoice(scope.householdId), today);
    case "tablet_battery": {
      const heat = await getTabletHeat(scope.householdId);
      return formatTabletHeat(heat.reading, heat.warnF, Date.now(), heat.alert !== null);
    }
    // The wall screen's own glance, from the cache: never a provider call, never a change.
    case "thermostats": return formatThermostats(await kioskThermostats(scope.householdId));
    // The vacuum's status through the same 30-second cache as Home's card, waiting at most 4 s
    // (then the last reading, with its age). Room names only, never the map.
    case "vacuum": return formatVacuums(await readVacuumsWithin(scope.householdId), Date.now());
    case "routines": {
      const routines = await kioskRoutines(db, scope.householdId, today, await snowOrColdToday(scope.householdId, today));
      // When each is open today (lib/routineWindowRules.ts): a morning routine on a day off opens with the
      // first kid's Hatch wake-up or Start, never at its set time. The school day is the server's verdict
      // (school calendar and the one-tap "No school today"; the family calendar's "no school" isn't read here).
      const morning = routines.some(routine => isMorningRoutine(routine.startsAt));
      const day = morning && timeZone
        ? { schoolDay: await routineSchoolDay(scope.householdId, timeZone, today, undefined), hatchWake: await routineHatchWake(scope.householdId, today) }
        : null;
      return formatRoutines(routines.map(routine => ({
        name: routine.name, kidName: routine.kidName, startsAt: routine.startsAt, endsAt: routine.endsAt, finished: routine.finished,
        steps: routine.steps.map(step => ({ text: step.text, done: step.done })),
        ...(day ? routineWhen(routine, day) : {}),
      })));
    }
  }
}
