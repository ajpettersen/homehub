import { db, kioskSchoolSettingsTable, type KioskLunchMenu } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import { CalendarFetchError, fetchPublicText } from "./kioskFeeds";

/**
 * School lunch from Nutrislice, the menu site many districts use (Minnetonka:
 * minnetonka.nutrislice.com). A parent pastes the menu's web link in
 * Settings; behind it Nutrislice serves the same menu as JSON, a week
 * (Sunday to Saturday) at a time:
 *   web: https://<district>.nutrislice.com/menu/<school>/<menu-type>
 *   API: https://<district>.api.nutrislice.com/menu/api/weeks/school/<school>/menu-type/<menu-type>/<yyyy>/<mm>/<dd>/
 * Days with no school come back with no items. Only Nutrislice's own hosts
 * are fetched, with the calendar feeds' rules (public https, size cap,
 * deadline, checked redirects), and a menu that fails keeps its last copy.
 */

export const MAX_LUNCH_MENUS = 3;
const MAX_MENU_BYTES = 2 * 1024 * 1024;
const MENU_TIMEOUT_MS = 10_000;
const CACHE_MS = 6 * 60 * 60_000;
const FAILURE_COOLDOWN_MS = 15 * 60_000;
const STALE_OK_MS = 3 * 24 * 60 * 60_000;
/** The wall screen never waits longer than this; a slow menu fills in on its next refresh. */
export const LUNCH_WAIT_MS = 2_500;
const MAX_ITEMS = 8;
const MAX_NAME = 80;

const SLUG = /^[a-z0-9][a-z0-9-]{0,79}$/;
const HOST = /^([a-z0-9][a-z0-9-]{0,62})(\.api)?\.nutrislice\.com$/;

export interface NutrisliceMenu { district: string; school: string; menuType: string }

/** The district, school and menu from a Nutrislice link (web or API form), or null. */
export function parseNutrisliceUrl(value: unknown): NutrisliceMenu | null {
  if (typeof value !== "string") return null;
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
  const host = HOST.exec(url.hostname.toLowerCase());
  if (!host || host[1] === "www" || host[1] === "api") return null;
  let parts: string[];
  try {
    parts = url.pathname.split("/").filter(Boolean).map(part => decodeURIComponent(part).toLowerCase());
  } catch {
    return null; // a malformed %-escape
  }
  let school: string | undefined;
  let menuType: string | undefined;
  if (parts[0] === "menu" && parts[1] === "api") {
    // /menu/api/weeks/school/<school>/menu-type/<type>/...
    const schoolAt = parts.indexOf("school");
    const typeAt = parts.indexOf("menu-type");
    school = schoolAt >= 0 ? parts[schoolAt + 1] : undefined;
    menuType = typeAt >= 0 ? parts[typeAt + 1] : undefined;
  } else if (parts[0] === "menu") {
    // /menu/<school>/<type>[/<date>]
    [, school, menuType] = parts;
  }
  menuType ??= "lunch";
  if (!school || !SLUG.test(school) || !SLUG.test(menuType)) return null;
  return { district: host[1], school, menuType };
}

/** The link a parent would open for this menu. */
export function nutrisliceWebUrl(menu: NutrisliceMenu): string {
  return `https://${menu.district}.nutrislice.com/menu/${menu.school}/${menu.menuType}`;
}

function sundayOf(dateOnly: string): string {
  const date = new Date(`${dateOnly}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() - date.getUTCDay());
  return date.toISOString().slice(0, 10);
}

export function nutrisliceWeekUrl(menu: NutrisliceMenu, dateOnly: string): string {
  const [year, month, day] = sundayOf(dateOnly).split("-");
  return `https://${menu.district}.api.nutrislice.com/menu/api/weeks/school/${menu.school}/menu-type/${menu.menuType}/${year}/${month}/${day}/?format=json`;
}

const allowNutrislice = (url: URL) => url.protocol === "https:" && HOST.test(url.hostname.toLowerCase());

/** One day's lunch: the main choices, the sides, and a note like "No School" if the menu has one. */
export interface LunchDay { date: string; entrees: string[]; sides: string[]; note: string | null }

interface NutrisliceItem {
  is_section_title?: boolean;
  is_holiday?: boolean;
  text?: string | null;
  category?: string | null;
  food?: { name?: string | null; food_category?: string | null } | null;
}

const clean = (value: unknown) => typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, MAX_NAME) : "";
const SIDE_CATEGORIES = new Set(["vegetable", "fruit", "grain", "other", "protein"]);

/** Each day of a Nutrislice week, read defensively (unknown shapes give empty days). */
export function parseNutrisliceWeek(body: unknown): LunchDay[] {
  const days = (body as { days?: unknown })?.days;
  if (!Array.isArray(days)) throw new CalendarFetchError("not_ical", "Not a Nutrislice menu");
  return days.flatMap((day): LunchDay[] => {
    const date = typeof day?.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day.date) ? day.date as string : null;
    if (!date) return [];
    const items: NutrisliceItem[] = Array.isArray(day.menu_items) ? day.menu_items : [];
    const entrees: string[] = [];
    const sides: string[] = [];
    let note: string | null = null;
    // "Beef Hot Dog" "on" "Hot Dog Bun": the bun belongs to the entree, not the sides.
    let skipNext = false;
    for (const item of items) {
      if (!item || item.is_section_title) continue;
      const text = clean(item.text);
      if (item.is_holiday && text) { note ??= text; continue; }
      const name = clean(item.food?.name);
      if (!name) {
        if (text && text.length <= 4) skipNext = true;
        else if (text) note ??= text;
        continue;
      }
      if (skipNext) { skipNext = false; continue; }
      const category = (item.food?.food_category ?? item.category ?? "").toLowerCase();
      if (category === "entree") { if (!entrees.includes(name)) entrees.push(name); }
      else if (SIDE_CATEGORIES.has(category) && !sides.includes(name)) sides.push(name);
    }
    return [{ date, entrees: entrees.slice(0, MAX_ITEMS), sides: sides.slice(0, MAX_ITEMS), note }];
  });
}

/**
 * What a week read says, for Settings: main dishes on some day ("mains"),
 * food but no main dishes ("no_mains": a breakfast menu, or a menu HomeHub
 * reads wrong), or nothing at all ("empty": no school, or not published yet).
 */
export function lunchWeekKind(days: LunchDay[]): "mains" | "no_mains" | "empty" {
  if (days.some(day => day.entrees.length > 0)) return "mains";
  if (days.some(day => day.sides.length > 0)) return "no_mains";
  return "empty";
}

/** The same school's lunch menu, for a link to another of its menus (breakfast). */
export function lunchMenuOf(menu: NutrisliceMenu): NutrisliceMenu {
  return { ...menu, menuType: "lunch" };
}

const weekCache = new Map<string, { at: number; days: LunchDay[] }>();
const weekFetches = new Map<string, Promise<LunchDay[]>>();
const weekFailures = new Map<string, { at: number; error: unknown }>();

async function readWeek(url: string): Promise<LunchDay[]> {
  const text = await fetchPublicText(url, {
    maxBytes: MAX_MENU_BYTES, timeoutMs: MENU_TIMEOUT_MS, accept: "application/json", userAgent: "HomeHub lunch menu", allowUrl: allowNutrislice,
  });
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new CalendarFetchError("not_ical", "Not a Nutrislice menu");
  }
  return parseNutrisliceWeek(body);
}

/** A week of one menu: cached 6 hours, failures held 15 minutes, a last good copy kept 3 days. */
export async function fetchLunchWeek(menu: NutrisliceMenu, dateOnly: string, options: { fresh?: boolean } = {}): Promise<LunchDay[]> {
  const url = nutrisliceWeekUrl(menu, dateOnly);
  const cached = weekCache.get(url);
  if (!options.fresh && cached && Date.now() - cached.at < CACHE_MS) return cached.days;
  const usable = cached && Date.now() - cached.at < STALE_OK_MS ? cached.days : null;
  const failure = weekFailures.get(url);
  if (!options.fresh && failure && Date.now() - failure.at < FAILURE_COOLDOWN_MS) {
    if (usable) return usable;
    throw failure.error;
  }
  let running = weekFetches.get(url);
  if (!running) {
    running = readWeek(url)
      .then(days => {
        weekFailures.delete(url);
        if (weekCache.size >= 100) weekCache.delete(weekCache.keys().next().value!);
        weekCache.set(url, { at: Date.now(), days });
        return days;
      }, err => {
        if (weekFailures.size >= 100) weekFailures.delete(weekFailures.keys().next().value!);
        weekFailures.set(url, { at: Date.now(), error: err });
        throw err;
      })
      .finally(() => weekFetches.delete(url));
    weekFetches.set(url, running);
  }
  if (usable && !options.fresh) {
    running.catch(() => undefined);
    return usable;
  }
  return running;
}

export interface ScreenLunch {
  label: string;
  status: "ok" | "pending" | "failed";
  today: LunchDay | null;
  tomorrow: LunchDay | null;
}

/** Today's and tomorrow's lunch for each menu, waiting at most `waitMs` before saying "pending". */
export async function getScreenLunches(menus: KioskLunchMenu[], today: string, tomorrow: string, waitMs = LUNCH_WAIT_MS): Promise<ScreenLunch[]> {
  const results = await Promise.all(menus.map(async (entry): Promise<ScreenLunch> => {
    const menu = parseNutrisliceUrl(entry.url);
    if (!menu) return { label: entry.label, status: "failed", today: null, tomorrow: null };
    // Tomorrow is in the next Nutrislice week only on a Saturday.
    const dates = sundayOf(today) === sundayOf(tomorrow) ? [today] : [today, tomorrow];
    const loading = Promise.all(dates.map(date => fetchLunchWeek(menu, date)))
      .then(lists => ({ ok: true as const, days: lists.flat() }), () => ({ ok: false as const, days: [] as LunchDay[] }));
    let timer: NodeJS.Timeout | undefined;
    const outcome = await Promise.race([loading, new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), waitMs); timer.unref?.(); })]);
    clearTimeout(timer);
    if (!outcome) {
      loading.catch(() => undefined);
      return { label: entry.label, status: "pending", today: null, tomorrow: null };
    }
    const find = (date: string) => outcome.days.find(day => day.date === date) ?? null;
    return { label: entry.label, status: outcome.ok ? "ok" : "failed", today: find(today), tomorrow: find(tomorrow) };
  }));
  return results;
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export interface SchoolSettings { recess: { label: string; time: string } | null; lunchMenus: KioskLunchMenu[] }

export const RECESS_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

/** What a parent set, or nothing (also before migration 0066 runs). */
export async function getSchoolSettings(householdId: number): Promise<SchoolSettings> {
  const row = await db.select().from(kioskSchoolSettingsTable).where(eq(kioskSchoolSettingsTable.householdId, householdId))
    .then(rows => rows[0] ?? null)
    .catch(err => {
      const code = (err as { code?: string })?.code;
      if (code !== "42P01") console.error("Failed to read wall screen school settings", code ?? (err as Error)?.name);
      return null;
    });
  const recess = row?.recessTime && RECESS_TIME.test(row.recessTime)
    ? { label: row.recessLabel?.trim() || "Recess", time: row.recessTime }
    : null;
  const lunchMenus = Array.isArray(row?.lunchMenus)
    ? row!.lunchMenus.filter(menu => typeof menu?.label === "string" && typeof menu?.url === "string").slice(0, MAX_LUNCH_MENUS)
    : [];
  return { recess, lunchMenus };
}

export async function saveRecess(householdId: number, recess: { label: string; time: string } | null): Promise<void> {
  const values = { recessLabel: recess?.label ?? null, recessTime: recess?.time ?? null };
  await db.insert(kioskSchoolSettingsTable).values({ householdId, ...values })
    .onConflictDoUpdate({ target: kioskSchoolSettingsTable.householdId, set: { ...values, updatedAt: sql`now()` } });
}

export async function saveLunchMenus(householdId: number, lunchMenus: KioskLunchMenu[]): Promise<void> {
  await db.insert(kioskSchoolSettingsTable).values({ householdId, lunchMenus })
    .onConflictDoUpdate({ target: kioskSchoolSettingsTable.householdId, set: { lunchMenus, updatedAt: sql`now()` } });
}
