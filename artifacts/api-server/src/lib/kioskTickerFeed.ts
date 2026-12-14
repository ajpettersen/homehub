// Gathers the wall screen ticker's lines for one household (lib/kioskTicker.ts
// has the rules). Every source is optional: one that fails or is slow just
// adds nothing. Answers are kept 30 seconds per household and time zone.
// Never log what's in a line.

import { and, desc, eq, gte, inArray, gt } from "drizzle-orm";
import {
  db,
  familyMembersTable,
  groceryItemsTable,
  groceryListsTable,
  kioskCountdownsTable,
  pointTransactionsTable,
} from "@workspace/db";

import { kioskPoints } from "./chorePoints";
import { getKioskWeather } from "./kioskFeeds";
import { getKioskFeedConfig } from "./kioskFeedSettings";
import { screenBoard } from "./kioskNotes";
import { loadSchoolCalendar } from "./schoolCalendars";
import {
  RECENT_FAMILY_MS,
  RECENT_STARS_MS,
  addDays,
  countdownItems,
  familyItems,
  finishItems,
  firstSnow,
  forecastNow,
  localNow,
  schoolItems,
  seasonItems,
  snowToday,
  starItems,
  trashItem,
  type RankedItem,
  type TickerItem,
  type TickerKind,
} from "./kioskTicker";
import { funItems } from "./kioskTickerFun";
import { getTickerSettings, saveFirstSnow } from "./kioskTickerSettings";
import { sportsItems } from "./kioskTickerSports";

export interface TickerAnswer {
  items: TickerItem[];
  /** How soon the screen should ask again: sooner while a game is on. */
  refreshSeconds: number;
}

const CACHE_MS = 30_000;
/** Each source gets this long; the summary waits 3 s for the whole ticker. A slow source (a cold Wikipedia fetch) finishes in the background and is cached for next time. */
const SOURCE_WAIT_MS = 2_500;
const cache = new Map<string, { at: number; answer: TickerAnswer }>();

function within<T>(work: Promise<T>, fallback: T, ms = SOURCE_WAIT_MS): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<T>(resolve => { timer = setTimeout(() => resolve(fallback), ms); timer.unref?.(); });
  return Promise.race([work.catch(() => fallback), late]).finally(() => clearTimeout(timer));
}

export async function buildTicker(scope: { householdId: number; propertyIds: number[] }, timeZone: string, now = new Date()): Promise<TickerAnswer> {
  const key = `${scope.householdId}:${timeZone}`;
  const cached = cache.get(key);
  if (cached && now.getTime() - cached.at < CACHE_MS) return cached.answer;

  const { settings, firstSnowOn } = await getTickerSettings(scope.householdId);
  if (!settings.enabled) return { items: [], refreshSeconds: 300 };
  const on = (kind: TickerKind) => settings.kinds[kind] !== false;
  const local = localNow(timeZone, now);
  const nowMs = now.getTime();
  const none: RankedItem[] = [];

  const sports = on("sports") && settings.teams.length ? within(sportsItems(settings.teams, timeZone, nowMs), none) : Promise.resolve(none);

  const school = on("school")
    ? within(loadSchoolCalendar(scope.householdId, timeZone, addDays(local.date, -5), addDays(local.date, 2)).then(calendar => schoolItems(calendar.days, local)), none)
    : Promise.resolve(none);

  const countdowns = on("countdowns")
    ? within(Promise.all([
      db.select({ id: familyMembersTable.id, name: familyMembersTable.name, birthDate: familyMembersTable.birthDate })
        // People only (parents and kids), never pets.
        .from(familyMembersTable).where(and(eq(familyMembersTable.householdId, scope.householdId), inArray(familyMembersTable.role, ["parent", "child"]))),
      db.select({ id: kioskCountdownsTable.id, name: kioskCountdownsTable.name, onDate: kioskCountdownsTable.onDate })
        .from(kioskCountdownsTable)
        .where(and(eq(kioskCountdownsTable.householdId, scope.householdId), gte(kioskCountdownsTable.onDate, local.date)))
        .limit(30)
        .catch(() => []),
    ]).then(([members, rows]) => countdownItems({ today: local.date, members, countdowns: rows })), none)
    : Promise.resolve(none);

  const trash = on("trash") ? Promise.resolve([trashItem(settings, local)].filter((item): item is RankedItem => item !== null)) : Promise.resolve(none);

  const stars = on("stars")
    ? within(Promise.all([
      kioskPoints(scope.householdId),
      db.select({ memberId: pointTransactionsTable.memberId, points: pointTransactionsTable.points, createdAt: pointTransactionsTable.createdAt })
        .from(pointTransactionsTable)
        .where(and(
          eq(pointTransactionsTable.householdId, scope.householdId),
          gte(pointTransactionsTable.createdAt, new Date(nowMs - RECENT_STARS_MS)),
          gt(pointTransactionsTable.points, 0),
          inArray(pointTransactionsTable.type, ["chore", "routine", "adjustment"]),
        ))
        .orderBy(desc(pointTransactionsTable.createdAt))
        .limit(50),
    ]).then(([points, recent]) => starItems({ kids: points.kids, recent, nowMs })), none)
    : Promise.resolve(none);

  const family = on("family")
    ? within(Promise.all([
      // Times only: item names are never read for the screen (a count, the owner's choice).
      scope.propertyIds.length === 0 ? Promise.resolve([]) : db.select({ createdAt: groceryItemsTable.createdAt })
        .from(groceryItemsTable)
        .innerJoin(groceryListsTable, eq(groceryItemsTable.listId, groceryListsTable.id))
        .where(and(
          inArray(groceryListsTable.propertyId, scope.propertyIds),
          eq(groceryItemsTable.checked, false),
          gte(groceryItemsTable.createdAt, new Date(nowMs - RECENT_FAMILY_MS)),
        ))
        .orderBy(desc(groceryItemsTable.createdAt))
        .limit(100),
      screenBoard(scope.householdId).catch(() => ({ enabled: false, notes: [] })),
    ]).then(([groceries, board]) => familyItems({ groceries, notes: board.enabled ? board.notes : [], nowMs })), none)
    : Promise.resolve(none);

  const fun = on("fun") ? within(funItems(local.date), none) : Promise.resolve(none);

  const season = on("season")
    ? within((async () => {
      const feeds = await getKioskFeedConfig(scope.householdId);
      if (!feeds.location) return none;
      const weather = await getKioskWeather(feeds.location.latitude, feeds.location.longitude);
      if (!weather) return none;
      // "Today" for the snow is the forecast place's own day, not the zone the screen sent.
      const placeNow = forecastNow(weather.utcOffsetSeconds, now);
      const placeToday = placeNow ? placeNow.slice(0, 10) : local.date;
      const snow = firstSnow(firstSnowOn, snowToday(weather.hourly, placeToday), placeToday);
      if (snow.store) await saveFirstSnow(scope.householdId, snow.store);
      return seasonItems({ sunset: weather.sunset, nowLocal: placeNow, firstSnowToday: snow.isFirst, today: placeToday });
    })(), none)
    : Promise.resolve(none);

  const all = (await Promise.all([sports, school, countdowns, trash, stars, family, fun, season])).flat();
  const items = finishItems(all);
  const live = items.some(item => item.id.endsWith(":live"));
  const answer = { items, refreshSeconds: live ? 60 : 180 };
  cache.set(key, { at: nowMs, answer });
  if (cache.size > 200) for (const [k, v] of cache) if (nowMs - v.at > CACHE_MS) cache.delete(k);
  return answer;
}

/** A settings change shows on the next ask, not 30 seconds later. */
export function forgetTicker(householdId: number): void {
  for (const key of cache.keys()) if (key.startsWith(`${householdId}:`)) cache.delete(key);
}
