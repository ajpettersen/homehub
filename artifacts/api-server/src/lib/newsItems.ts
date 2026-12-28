/**
 * News a parent or the owner's assistant sends in for the wall screen's family
 * news (the owner, 2026-12-27; routes/newsItems.ts, migration 0160
 * `news_items`; the rules are lib/newsItemRules.ts). An item is read on its
 * day only, and deleted a week later. The news plays well with none.
 *
 * Before 0160 the wall screen reads none and everything else throws
 * NewsItemsNeedMigration (503). Never log an item, a name or a source.
 */
import { and, asc, eq, lt, or, sql } from "drizzle-orm";
import { db, newsItemsTable } from "@workspace/db";
import { isMissingTable } from "./dbErrors";
import { addMaintenanceDays } from "./maintenanceDates";
import { NEWS_ITEMS_A_DAY, sameNewsItem, type NewsItem, type NewsItemInput, type NewsKind, type NewsOutcome } from "./newsItemRules";

type Executor = typeof db | Parameters<Parameters<typeof db["transaction"]>[0]>[0];

/** An item is deleted this long after its day. */
const KEEP_DAYS = 7;

export class NewsItemsNeedMigration extends Error {}

async function ready<T>(work: Promise<T>): Promise<T> {
  try {
    return await work;
  } catch (err) {
    if (isMissingTable(err)) throw new NewsItemsNeedMigration("Migration 0160 hasn't been applied");
    throw err;
  }
}

function asItem(row: typeof newsItemsTable.$inferSelect): NewsItem {
  return { id: row.itemId, date: row.day, kind: row.kind as NewsKind, text: row.text, kid: row.kid, outcome: row.outcome as NewsOutcome | null, sourceName: row.sourceName, sourceUrl: row.sourceUrl, updatedAt: row.updatedAt.toISOString() };
}

const ORDER = [asc(newsItemsTable.day), asc(newsItemsTable.id)] as const;

/** By day, soonest first; the last week's too. */
export async function listNewsItems(ex: Executor, householdId: number): Promise<NewsItem[]> {
  return (await ready(ex.select().from(newsItemsTable).where(eq(newsItemsTable.householdId, householdId)).orderBy(...ORDER).limit(200).execute())).map(asItem);
}

export async function getNewsItem(ex: Executor, householdId: number, itemId: string): Promise<NewsItem | null> {
  const [row] = await ready(ex.select().from(newsItemsTable).where(and(eq(newsItemsTable.householdId, householdId), eq(newsItemsTable.itemId, itemId))).limit(1).execute());
  return row ? asItem(row) : null;
}

/** For the wall screen: `today`'s only, in the order they were first sent. None before 0160; null when they can't be read (logged by the error's name only), so the screen keeps what it had. Old ones go here too, so they go even when nothing more is ever sent. */
export async function newsItemsForScreen(householdId: number, today: string, ex: Executor = db): Promise<NewsItem[] | null> {
  try {
    await ex.delete(newsItemsTable).where(and(eq(newsItemsTable.householdId, householdId), lt(newsItemsTable.day, addMaintenanceDays(today, -KEEP_DAYS))));
    return (await ex.select().from(newsItemsTable).where(and(eq(newsItemsTable.householdId, householdId), eq(newsItemsTable.day, today))).orderBy(...ORDER).limit(NEWS_ITEMS_A_DAY)).map(asItem);
  } catch (err) {
    if (isMissingTable(err)) return [];
    // Loaded only when something goes wrong, as in lib/kioskSportsNews.ts.
    const errName = err instanceof Error ? err.name : "unknown";
    void import("./logger").then(({ logger }) => logger.warn({ errName }, "Family news items couldn't be read"), () => {});
    return null;
  }
}

export type PutResult = { kind: "ok"; created: boolean; changed: boolean; item: NewsItem } | { kind: "tooMany" };

/** Creates or replaces the item with this id. The same item again changes nothing. */
export async function putNewsItem(ex: Executor, householdId: number, itemId: string, input: NewsItemInput, today: string): Promise<PutResult> {
  return ready(ex.transaction(async tx => {
    // One write at a time per household, so two can't both take a day's last place.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('homehub-news-items'), ${householdId})`);
    await tx.delete(newsItemsTable).where(and(eq(newsItemsTable.householdId, householdId), lt(newsItemsTable.day, addMaintenanceDays(today, -KEEP_DAYS))));
    const items = (await tx.select().from(newsItemsTable).where(and(
      eq(newsItemsTable.householdId, householdId),
      or(eq(newsItemsTable.itemId, itemId), eq(newsItemsTable.day, input.date)),
    ))).map(asItem);
    const before = items.find(item => item.id === itemId);
    if (before && sameNewsItem(before, input)) return { kind: "ok" as const, created: false, changed: false, item: before };
    if (items.filter(item => item.id !== itemId && item.date === input.date).length >= NEWS_ITEMS_A_DAY) return { kind: "tooMany" as const };
    const values = { day: input.date, kind: input.kind, text: input.text, kid: input.kid, outcome: input.outcome, sourceName: input.sourceName, sourceUrl: input.sourceUrl, updatedAt: new Date() };
    const [row] = await tx.insert(newsItemsTable).values({ householdId, itemId, ...values })
      .onConflictDoUpdate({ target: [newsItemsTable.householdId, newsItemsTable.itemId], set: values }).returning();
    return { kind: "ok" as const, created: !before, changed: true, item: asItem(row) };
  }));
}

export async function deleteNewsItem(ex: Executor, householdId: number, itemId: string): Promise<boolean> {
  return (await ready(ex.delete(newsItemsTable).where(and(eq(newsItemsTable.householdId, householdId), eq(newsItemsTable.itemId, itemId))).returning({ id: newsItemsTable.id }).execute())).length > 0;
}
