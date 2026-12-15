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
/** Breakfast menus a parent can add next to the lunch ones (stored in the same list, told apart by the link). */
export const MAX_BREAKFAST_MENUS = 3;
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

/** A Nutrislice breakfast menu ("breakfast", "breakfast-2", "grab-n-go-breakfast"…). */
export function isBreakfastMenu(menu: NutrisliceMenu): boolean {
  return menu.menuType.includes("breakfast");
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

export interface ScreenBreakfast { label: string; items: string[] }

/**
 * The breakfast menus to read: each one a parent added, then the same school's
 * Nutrislice "breakfast" menu worked out from each lunch link (nothing more for
 * a parent to paste) for schools that have no breakfast link of their own.
 */
export function breakfastMenusToRead(lunchMenus: KioskLunchMenu[], breakfastMenus: KioskLunchMenu[] = []): KioskLunchMenu[] {
  const seen = new Set<string>();
  const schools = new Set<string>();
  const out: KioskLunchMenu[] = [];
  for (const entry of breakfastMenus) {
    const menu = parseNutrisliceUrl(entry.url);
    if (!menu || !isBreakfastMenu(menu)) continue;
    const url = nutrisliceWebUrl(menu);
    if (seen.has(url)) continue;
    seen.add(url);
    schools.add(`${menu.district}/${menu.school}`);
    out.push({ label: entry.label, url });
  }
  for (const entry of lunchMenus) {
    const menu = parseNutrisliceUrl(entry.url);
    if (!menu || menu.menuType !== "lunch" || schools.has(`${menu.district}/${menu.school}`)) continue;
    const url = nutrisliceWebUrl({ ...menu, menuType: "breakfast" });
    if (seen.has(url)) continue;
    seen.add(url);
    out.push({ label: entry.label, url });
  }
  return out;
}

/** A breakfast day's foods: breakfast menus have few or no "entree" items, so the first few foods count. */
function breakfastItems(day: LunchDay | null, max: number): string[] {
  return day ? (day.entrees.length ? day.entrees : day.sides).slice(0, max) : [];
}

/** Today's school breakfast for the School morning view. A school with no breakfast menu just has none. */
export async function getScreenBreakfasts(lunchMenus: KioskLunchMenu[], today: string, waitMs = LUNCH_WAIT_MS, breakfastMenus: KioskLunchMenu[] = []): Promise<ScreenBreakfast[]> {
  const menus = breakfastMenusToRead(lunchMenus, breakfastMenus);
  if (!menus.length) return [];
  const read = await getScreenLunches(menus, today, today, waitMs);
  return read.flatMap(found => {
    const items = breakfastItems(found.today, 4);
    return items.length ? [{ label: found.label, items }] : [];
  });
}

/** One menu's school days this week, for the Meals tab: main dishes (lunch) or the first foods (breakfast). */
export interface ScreenMenuWeek { label: string; kind: "lunch" | "breakfast"; days: Array<{ date: string; items: string[] }> }

/**
 * This week's school lunch and breakfast (Monday to Friday of `weekStart`'s
 * week) for the wall screen's Meals tab. One Nutrislice week read per menu
 * (cached like the rest); a menu that's slow or fails is just left out.
 */
export async function getScreenMenuWeek(lunchMenus: KioskLunchMenu[], breakfastMenus: KioskLunchMenu[], weekStart: string, waitMs = LUNCH_WAIT_MS): Promise<ScreenMenuWeek[]> {
  const weekdays = [0, 1, 2, 3, 4].map(offset => {
    const date = new Date(`${weekStart}T12:00:00Z`);
    date.setUTCDate(date.getUTCDate() + offset);
    return date.toISOString().slice(0, 10);
  });
  const wanted = [
    ...lunchMenus.map(entry => ({ entry, kind: "lunch" as const })),
    ...breakfastMenusToRead(lunchMenus, breakfastMenus).map(entry => ({ entry, kind: "breakfast" as const })),
  ];
  const results = await Promise.all(wanted.map(async ({ entry, kind }): Promise<ScreenMenuWeek | null> => {
    const menu = parseNutrisliceUrl(entry.url);
    if (!menu) return null;
    const loading = fetchLunchWeek(menu, weekdays[0]).then(days => days, () => null);
    let timer: NodeJS.Timeout | undefined;
    const days = await Promise.race([loading, new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), waitMs); timer.unref?.(); })]);
    clearTimeout(timer);
    if (!days) return null;
    const found = weekdays.flatMap(date => {
      const day = days.find(item => item.date === date) ?? null;
      const items = kind === "lunch" ? (day?.entrees ?? []).slice(0, 3) : breakfastItems(day, 3);
      return items.length ? [{ date, items }] : [];
    });
    return found.length ? { label: entry.label, kind, days: found } : null;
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
  /** Lunch menus only (what every lunch reader uses). */
  lunchMenus: KioskLunchMenu[];
  /** Breakfast menus a parent added (Meals tab and the School morning view). */
  breakfastMenus: KioskLunchMenu[];
  /** Both, as stored: Settings removes a menu by its place in this list. */
  storedMenus: KioskLunchMenu[];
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

type SchoolRow = { recessLabel: string | null; recessTime: string | null; kidRecesses?: unknown; lunchMenus: KioskLunchMenu[] | null };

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
  const storedMenus = Array.isArray(row?.lunchMenus)
    ? row!.lunchMenus.filter(menu => typeof menu?.label === "string" && typeof menu?.url === "string").slice(0, MAX_LUNCH_MENUS + MAX_BREAKFAST_MENUS)
    : [];
  const breakfast = (menu: KioskLunchMenu) => { const parsed = parseNutrisliceUrl(menu.url); return !!parsed && isBreakfastMenu(parsed); };
  const lunchMenus = storedMenus.filter(menu => !breakfast(menu)).slice(0, MAX_LUNCH_MENUS);
  const breakfastMenus = storedMenus.filter(breakfast).slice(0, MAX_BREAKFAST_MENUS);
  const recess = row?.recessTime && RECESS_TIME.test(row.recessTime) ? { label: row.recessLabel?.trim() || "Recess", time: row.recessTime } : null;
  return { recess, kidRecesses: cleanKidRecesses(row?.kidRecesses), lunchMenus, breakfastMenus, storedMenus };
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

export async function saveLunchMenus(householdId: number, lunchMenus: KioskLunchMenu[]): Promise<void> {
  try {
    await db.insert(kioskSchoolSettingsTable).values({ householdId, lunchMenus })
      .onConflictDoUpdate({ target: kioskSchoolSettingsTable.householdId, set: { lunchMenus, updatedAt: sql`now()` } });
  } catch (err) {
    // Before migration 0099 (Drizzle names its new columns in every insert).
    if (pgCode(err) !== "42703") throw err;
    await db.execute(sql`INSERT INTO kiosk_school_settings (household_id, lunch_menus)
      VALUES (${householdId}, ${JSON.stringify(lunchMenus)}::jsonb)
      ON CONFLICT (household_id) DO UPDATE SET lunch_menus = EXCLUDED.lunch_menus, updated_at = now()`);
  }
}
