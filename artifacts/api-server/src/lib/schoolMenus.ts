import { db, kioskSchoolSettingsTable, type KioskSchoolMenu } from "@workspace/db";
import { eq, sql } from "drizzle-orm";
import { CalendarFetchError, fetchPublicText } from "./kioskFeeds";

/**
 * School breakfast from Nutrislice, the menu site many districts use
 * (Minnetonka: minnetonka.nutrislice.com). A parent pastes one of the school's
 * menu links in Settings; behind it Nutrislice serves the same menu as JSON, a
 * week (Sunday to Saturday) at a time:
 *   web: https://<district>.nutrislice.com/menu/<school>/<menu-type>
 *   API: https://<district>.api.nutrislice.com/menu/api/weeks/school/<school>/menu-type/<menu-type>/<yyyy>/<mm>/<dd>/
 * Only the school's breakfast is read (the owner removed school lunch on
 * 2026-12-17): a stored link to any other of the school's menus stands for
 * the school, and its "breakfast" menu is what's read. Days with no school
 * come back with no items. Only Nutrislice's own hosts are fetched, with the
 * calendar feeds' rules (public https, size cap, deadline, checked
 * redirects), and a menu that fails keeps its last copy.
 */

/** Schools a parent can add. */
export const MAX_SCHOOL_MENUS = 3;
/** Stored links read (older households may have kept up to six: three of each kind). */
const MAX_STORED_MENUS = 6;
const MAX_MENU_BYTES = 2 * 1024 * 1024;
const MENU_TIMEOUT_MS = 10_000;
const CACHE_MS = 6 * 60 * 60_000;
const FAILURE_COOLDOWN_MS = 15 * 60_000;
const STALE_OK_MS = 3 * 24 * 60 * 60_000;
/** The wall screen never waits longer than this; a slow menu fills in on its next refresh. */
export const MENU_WAIT_MS = 2_500;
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
  menuType ??= "breakfast";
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

/** One day of a menu: its "entree" items, the other foods, and a note like "No School" if the menu has one. */
export interface MenuDay { date: string; entrees: string[]; sides: string[]; note: string | null }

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
export function parseNutrisliceWeek(body: unknown): MenuDay[] {
  const days = (body as { days?: unknown })?.days;
  if (!Array.isArray(days)) throw new CalendarFetchError("not_ical", "Not a Nutrislice menu");
  return days.flatMap((day): MenuDay[] => {
    const date = typeof day?.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(day.date) ? day.date as string : null;
    if (!date) return [];
    const items: NutrisliceItem[] = Array.isArray(day.menu_items) ? day.menu_items : [];
    const entrees: string[] = [];
    const sides: string[] = [];
    let note: string | null = null;
    // "Beef Hot Dog" "on" "Hot Dog Bun": the bun belongs to the item before it.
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

/** A Nutrislice breakfast menu ("breakfast", "breakfast-2", "grab-n-go-breakfast"…). */
export function isBreakfastMenu(menu: NutrisliceMenu): boolean {
  return menu.menuType.includes("breakfast");
}

/** The school's breakfast menu: the link itself if it is one, else the same school's "breakfast". */
export function breakfastMenuOf(menu: NutrisliceMenu): NutrisliceMenu {
  return isBreakfastMenu(menu) ? menu : { ...menu, menuType: "breakfast" };
}

/** A breakfast day's foods: breakfast menus have few or no "entree" items, so the first few foods count. */
export function breakfastItems(day: MenuDay | null | undefined, max: number): string[] {
  return day ? (day.entrees.length ? day.entrees : day.sides).slice(0, max) : [];
}

const weekCache = new Map<string, { at: number; days: MenuDay[] }>();
const weekFetches = new Map<string, Promise<MenuDay[]>>();
const weekFailures = new Map<string, { at: number; error: unknown }>();

async function readWeek(url: string): Promise<MenuDay[]> {
  const text = await fetchPublicText(url, {
    maxBytes: MAX_MENU_BYTES, timeoutMs: MENU_TIMEOUT_MS, accept: "application/json", userAgent: "HomeHub school menu", allowUrl: allowNutrislice,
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
export async function fetchMenuWeek(menu: NutrisliceMenu, dateOnly: string, options: { fresh?: boolean } = {}): Promise<MenuDay[]> {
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

/** One menu's week, or null when it's slow (past `waitMs`) or failed. */
async function weekWithin(menu: NutrisliceMenu, dateOnly: string, waitMs: number): Promise<MenuDay[] | null> {
  const loading = fetchMenuWeek(menu, dateOnly).then(days => days, () => null);
  let timer: NodeJS.Timeout | undefined;
  const days = await Promise.race([loading, new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), waitMs); timer.unref?.(); })]);
  clearTimeout(timer);
  return days;
}

/**
 * The breakfast menus to read, one per school: links a parent added that are
 * breakfast menus first, then for every other stored link (older households
 * stored the school's lunch link) that school's "breakfast" menu.
 */
export function breakfastMenusToRead(stored: KioskSchoolMenu[]): KioskSchoolMenu[] {
  const schools = new Set<string>();
  const out: KioskSchoolMenu[] = [];
  const parsed = stored.flatMap(entry => {
    const menu = parseNutrisliceUrl(entry.url);
    return menu ? [{ label: entry.label, menu }] : [];
  });
  for (const pass of [true, false]) {
    for (const { label, menu } of parsed) {
      if (isBreakfastMenu(menu) !== pass) continue;
      const school = `${menu.district}/${menu.school}`;
      if (schools.has(school)) continue;
      schools.add(school);
      out.push({ label, url: nutrisliceWebUrl(breakfastMenuOf(menu)) });
    }
  }
  return out;
}

export interface ScreenBreakfast { label: string; items: string[] }

/** Today's school breakfast for the School morning view. A school with no breakfast menu just has none. */
export async function getScreenBreakfasts(stored: KioskSchoolMenu[], today: string, waitMs = MENU_WAIT_MS): Promise<ScreenBreakfast[]> {
  const menus = breakfastMenusToRead(stored);
  const read = await Promise.all(menus.map(async (entry): Promise<ScreenBreakfast | null> => {
    const menu = parseNutrisliceUrl(entry.url);
    const days = menu ? await weekWithin(menu, today, waitMs) : null;
    const items = breakfastItems(days?.find(day => day.date === today), 4);
    return items.length ? { label: entry.label, items } : null;
  }));
  return read.filter((found): found is ScreenBreakfast => !!found);
}

/** One school's breakfast on its school days this week, for the Meals tab (`kind` is for older screens). */
export interface ScreenMenuWeek { label: string; kind: "breakfast"; days: Array<{ date: string; items: string[] }> }

/**
 * This week's school breakfast (Monday to Friday of `weekStart`'s week) for
 * the wall screen's Meals tab. One Nutrislice week read per school (cached
 * like the rest); a menu that's slow or fails is just left out.
 */
export async function getScreenMenuWeek(stored: KioskSchoolMenu[], weekStart: string, waitMs = MENU_WAIT_MS): Promise<ScreenMenuWeek[]> {
  const weekdays = [0, 1, 2, 3, 4].map(offset => {
    const date = new Date(`${weekStart}T12:00:00Z`);
    date.setUTCDate(date.getUTCDate() + offset);
    return date.toISOString().slice(0, 10);
  });
  const results = await Promise.all(breakfastMenusToRead(stored).map(async (entry): Promise<ScreenMenuWeek | null> => {
    const menu = parseNutrisliceUrl(entry.url);
    const days = menu ? await weekWithin(menu, weekdays[0], waitMs) : null;
    if (!days) return null;
    const found = weekdays.flatMap(date => {
      const items = breakfastItems(days.find(day => day.date === date), 3);
      return items.length ? [{ date, items }] : [];
    });
    return found.length ? { label: entry.label, kind: "breakfast", days: found } : null;
  }));
  return results.filter((found): found is ScreenMenuWeek => !!found);
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

export interface Recess { label: string; time: string }
export interface SchoolSettings {
  /** The household's older single recess time (before per-kid times); kids with no entry of their own use it. */
  recess: Recess | null;
  /** Each kid's own recess times by family member id; a missing kid falls back to `recess`, [] means none. */
  kidRecesses: Record<string, string[]>;
  /**
   * The schools' Nutrislice links, as stored: each stands for its school, whose
   * breakfast is what's read (breakfastMenusToRead). Settings removes one by
   * its place in this list.
   */
  menus: KioskSchoolMenu[];
}

export const RECESS_TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
/** Recess times per kid. */
export const MAX_KID_RECESSES = 2;

/** Postgres's error code, also when Drizzle wraps the error (DrizzleQueryError keeps it on `cause`). */
function pgCode(err: unknown): string | undefined {
  const value = err as { code?: unknown; cause?: { code?: unknown } } | null;
  const code = value?.code ?? value?.cause?.code;
  return typeof code === "string" ? code : undefined;
}

type SchoolRow = { recessLabel: string | null; recessTime: string | null; kidRecesses?: unknown; lunchMenus: KioskSchoolMenu[] | null };

function readRow(householdId: number): Promise<SchoolRow | null> {
  const where = eq(kioskSchoolSettingsTable.householdId, householdId);
  return db.select().from(kioskSchoolSettingsTable).where(where).then(rows => rows[0] ?? null)
    .catch(err => {
      // Before migration 0099: kid_recesses is missing, so read the older columns.
      if (pgCode(err) !== "42703") throw err;
      return db.select({
        recessLabel: kioskSchoolSettingsTable.recessLabel,
        recessTime: kioskSchoolSettingsTable.recessTime,
        lunchMenus: kioskSchoolSettingsTable.lunchMenus,
      }).from(kioskSchoolSettingsTable).where(where).then(rows => rows[0] ?? null);
    });
}

/** Up to MAX_KID_RECESSES valid times, earliest first, no repeats. */
export function cleanRecessTimes(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const times = value.filter((time): time is string => typeof time === "string" && RECESS_TIME.test(time));
  return [...new Set(times)].sort().slice(0, MAX_KID_RECESSES);
}

function cleanKidRecesses(value: unknown): Record<string, string[]> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, string[]> = {};
  for (const [id, times] of Object.entries(value as Record<string, unknown>)) {
    if (/^\d{1,9}$/.test(id)) out[id] = cleanRecessTimes(times);
  }
  return out;
}

/** What a parent set, or nothing (also before migration 0066 runs). */
export async function getSchoolSettings(householdId: number): Promise<SchoolSettings> {
  const row = await readRow(householdId)
    .catch(err => {
      const code = pgCode(err);
      if (code !== "42P01") console.error("Failed to read wall screen school settings", code ?? (err as Error)?.name);
      return null;
    });
  // The column is still called lunch_menus (migration 0066): renaming it would
  // rewrite production's stored link for nothing. What it holds is the
  // schools' links, read only for their breakfast.
  const menus = Array.isArray(row?.lunchMenus)
    ? row!.lunchMenus.filter(menu => typeof menu?.label === "string" && typeof menu?.url === "string").slice(0, MAX_STORED_MENUS)
    : [];
  const recess = row?.recessTime && RECESS_TIME.test(row.recessTime) ? { label: row.recessLabel?.trim() || "Recess", time: row.recessTime } : null;
  return { recess, kidRecesses: cleanKidRecesses(row?.kidRecesses), menus };
}

/** Each kid's recess times: their own, else the household's older single time, else none. */
export function recessTimesFor(settings: Pick<SchoolSettings, "recess" | "kidRecesses">, memberId: number): { times: string[]; inherited: boolean } {
  const own = settings.kidRecesses[String(memberId)];
  if (own) return { times: own, inherited: false };
  return { times: settings.recess ? [settings.recess.time] : [], inherited: !!settings.recess };
}

/**
 * Saves the kids' recess times, replacing what was saved. Settings sends every
 * kid, so after a save none falls back to the household's older time; a kid
 * left out of the map still would.
 */
export async function saveKidRecesses(householdId: number, kidRecesses: Record<string, string[]>): Promise<void> {
  try {
    await db.insert(kioskSchoolSettingsTable).values({ householdId, kidRecesses })
      .onConflictDoUpdate({ target: kioskSchoolSettingsTable.householdId, set: { kidRecesses, updatedAt: sql`now()` } });
  } catch (err) {
    if (pgCode(err) === "42703") throw new KidRecessesNotReady();
    throw err;
  }
}

/** Migration 0099 isn't applied yet: per-kid recess times can't be saved. */
export class KidRecessesNotReady extends Error { name = "KidRecessesNotReady"; }

/** Saves the schools' links (into the older lunch_menus column; see getSchoolSettings). */
export async function saveSchoolMenus(householdId: number, menus: KioskSchoolMenu[]): Promise<void> {
  try {
    await db.insert(kioskSchoolSettingsTable).values({ householdId, lunchMenus: menus })
      .onConflictDoUpdate({ target: kioskSchoolSettingsTable.householdId, set: { lunchMenus: menus, updatedAt: sql`now()` } });
  } catch (err) {
    // Before migration 0099 (Drizzle names its new columns in every insert).
    if (pgCode(err) !== "42703") throw err;
    await db.execute(sql`INSERT INTO kiosk_school_settings (household_id, lunch_menus)
      VALUES (${householdId}, ${JSON.stringify(menus)}::jsonb)
      ON CONFLICT (household_id) DO UPDATE SET lunch_menus = EXCLUDED.lunch_menus, updated_at = now()`);
  }
}
