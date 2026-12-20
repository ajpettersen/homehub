// Wires lib/calendarSuggestions.ts to the database, OpenAI and the calendar,
// runs it every half hour for households with calendars, and gives Home's
// "For you" its "Get ready" rows plus the add / dismiss / undo actions.
//
// Signed-in app only: nothing here is reachable from /api/kiosk or voice.
// Before migration 0130 every read answers "not ready" and the job does
// nothing, quietly. Logs carry counts and milliseconds, never titles.
import { readFileSync } from "node:fs";
import { and, asc, eq, gt, inArray, isNotNull, lt, sql } from "drizzle-orm";
import {
  db,
  calendarSuggestionAnswersTable,
  calendarSuggestionsTable,
  choresTable,
  familyMembersTable,
  kioskSettingsTable,
  propertiesTable,
  todoItemsTable,
} from "@workspace/db";
import { openai } from "@workspace/integrations-openai-ai-server";
import { withAiFeature } from "./aiUsageScope";
import { choreKids, createSuggester, eventKey, undoOutcome, storedIdeas, type IdeaEvent, type IdeaFor, type IdeaPerson, type SuggestionStore } from "./calendarSuggestions";
import type { SortingClient } from "./calendarSorting";
import { getWallScreenCalendar, type ScreenCalendarEvent } from "./calendarSortingService";
import { householdPeople } from "./calendarPeopleService";
import { getKioskFeedConfig } from "./kioskFeedSettings";
import { resolveKioskHousehold } from "./kioskAccess";
import { householdZones } from "./parentAlerts";
import { addMaintenanceDays, dateInMaintenanceTimeZone } from "./maintenanceDates";
import { KIDS_BY_AGE } from "./chorePoints";
import { ensureHouseProjectsList } from "./houseProjects";

/** Missing table (42P01) or column (42703): migration 0130 isn't applied yet. */
export function suggestionsNeedMigration(err: unknown): boolean {
  const code = (err as { code?: string; cause?: { code?: string } } | null)?.code
    ?? (err as { cause?: { code?: string } } | null)?.cause?.code;
  return code === "42P01" || code === "42703";
}

const ANSWER_KEEP_DAYS = 30;
const ROW_KEEP_DAYS = 14;
/** How long after Add or Not needed the server still takes Undo. */
export const UNDO_WINDOW_MS = 2 * 60_000;

const store: SuggestionStore = {
  async loadAnswers(householdId, keys) {
    if (keys.length === 0) return new Map();
    const rows = await db.select({ key: calendarSuggestionAnswersTable.answerKey, ideas: calendarSuggestionAnswersTable.ideas })
      .from(calendarSuggestionAnswersTable)
      .where(and(
        eq(calendarSuggestionAnswersTable.householdId, householdId),
        inArray(calendarSuggestionAnswersTable.answerKey, keys),
        gt(calendarSuggestionAnswersTable.createdAt, new Date(Date.now() - ANSWER_KEEP_DAYS * 24 * 60 * 60_000)),
      ));
    // People are checked again when a row is added, so the raw list is fine here.
    return new Map(rows.map(row => [row.key, storedIdeas(row.ideas, peopleCache.get(householdId) ?? [])]));
  },
  async saveAnswer(householdId, key, ideas) {
    await db.insert(calendarSuggestionAnswersTable).values({ householdId, answerKey: key, ideas })
      .onConflictDoUpdate({
        target: [calendarSuggestionAnswersTable.householdId, calendarSuggestionAnswersTable.answerKey],
        set: { ideas, createdAt: new Date() },
      });
  },
  async saveSuggestions(householdId, rows) {
    if (rows.length === 0) return 0;
    const inserted = await db.insert(calendarSuggestionsTable)
      .values(rows.map(row => ({ householdId, ...row })))
      // An occurrence's idea, once there (open, added or dismissed), is never replaced.
      .onConflictDoNothing()
      .returning({ id: calendarSuggestionsTable.id });
    return inserted.length;
  },
};

/** The household's people for the last run, so stored answers are checked against the same list. */
const peopleCache = new Map<number, IdeaPerson[]>();

const client: SortingClient = {
  chat: {
    completions: {
      // Named for the AI usage card, whichever request needed the calendar (lib/aiUsageScope.ts).
      create: (body, options) => withAiFeature("calendar-ideas", () => openai.chat.completions.create(
        body as unknown as Parameters<typeof openai.chat.completions.create>[0] & { stream?: false },
        options,
      )) as unknown as ReturnType<SortingClient["chat"]["completions"]["create"]>,
    },
  },
};

export const suggester = createSuggester({
  client: () => client,
  store,
  moderate: async texts => {
    const response = await openai.moderations.create(
      { model: "omni-moderation-latest", input: texts.map(text => text.slice(0, 1000)) },
      { timeout: 4_000, maxRetries: 0 },
    );
    const results = response.results ?? [];
    if (results.length !== texts.length) throw new Error("Moderation answered the wrong number of results");
    return results.map(result => result?.flagged !== false);
  },
  warn: (message, code) => console.warn(message, code),
});

export function toIdeaEvent(event: ScreenCalendarEvent): IdeaEvent {
  return {
    id: event.id,
    title: event.title,
    start: event.start,
    end: event.end,
    allDay: event.allDay,
    calendar: event.calendar,
    kind: event.kind,
    peopleIds: event.people.map(person => person.id),
  };
}

/**
 * Local testing only (ignored in production, like TICKER_ESPN_URL): a JSON
 * file `{ "householdId": 1, "events": [ScreenCalendarEvent…] }` stands in for
 * that household's calendar, since the real feeds only fetch public https
 * addresses. Never set in Railway.
 */
function fakeCalendar(householdId?: number): { householdId: number; events: ScreenCalendarEvent[] } | null {
  const file = process.env.NODE_ENV !== "production" ? process.env.CALENDAR_IDEAS_FAKE_EVENTS : undefined;
  if (!file) return null;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as { householdId: number; events: ScreenCalendarEvent[] };
    return householdId === undefined || parsed.householdId === householdId ? parsed : null;
  } catch {
    return null;
  }
}

/** The household's calendar as the wall screen gets it (family/work sorted, people assigned). */
async function calendarFor(householdId: number): Promise<ScreenCalendarEvent[] | null> {
  const fake = fakeCalendar(householdId);
  if (fake) return fake.events;
  const feeds = await getKioskFeedConfig(householdId);
  if (feeds.calendars.length === 0) return null;
  return (await getWallScreenCalendar(householdId, feeds.calendars)).events;
}

/** One household's run. Never throws. */
export async function runCalendarSuggestions(householdId: number, now = new Date()): Promise<{ saved: number; asked: number; modelMs: number } | null> {
  try {
    const events = await calendarFor(householdId);
    if (!events) return null;
    const [zones, people] = await Promise.all([
      householdZones([householdId]),
      householdPeople(householdId),
    ]);
    const ideaPeople = people.map(person => ({ id: person.id, name: person.name, role: person.role }));
    peopleCache.set(householdId, ideaPeople);
    const result = await suggester.run(householdId, events.map(toIdeaEvent), ideaPeople, zones.get(householdId) ?? "UTC", now);
    return { saved: result.saved, asked: result.asked, modelMs: result.modelMs };
  } catch (err) {
    if (!suggestionsNeedMigration(err)) console.warn("Calendar ideas run failed", (err as { code?: string })?.code ?? (err as Error)?.name);
    return null;
  }
}

/** Households whose calendars are set (in Settings, or the wall screen's Railway variables). */
async function householdsWithCalendars(): Promise<number[]> {
  const rows = await db.select({ householdId: kioskSettingsTable.householdId }).from(kioskSettingsTable)
    .where(isNotNull(kioskSettingsTable.calendarsEncrypted))
    .catch(() => [] as Array<{ householdId: number }>);
  const ids = new Set(rows.map(row => row.householdId));
  const fake = fakeCalendar();
  if (fake) ids.add(fake.householdId);
  if (process.env.KIOSK_CALENDAR_ICS_URLS) {
    const kiosk = await resolveKioskHousehold().catch(() => null);
    if (kiosk) ids.add(kiosk.id);
  }
  return [...ids];
}

let ready: boolean | null = null;
let readyCheckedAt = 0;

/** Whether migration 0130 is in (checked at most every 10 minutes). */
export async function suggestionsReady(): Promise<boolean> {
  if (ready && Date.now() - readyCheckedAt < 10 * 60_000) return true;
  if (ready === false && Date.now() - readyCheckedAt < 10 * 60_000) return false;
  readyCheckedAt = Date.now();
  ready = await db.select({ id: calendarSuggestionsTable.id }).from(calendarSuggestionsTable).limit(1)
    .then(() => true, err => { if (!suggestionsNeedMigration(err)) throw err; return false; })
    .catch(() => false);
  return ready;
}

let jobRunning = false;
let lastPrune = 0;

export async function runCalendarSuggestionsJob(log: { info: (data: object, message: string) => void; warn: (data: object, message: string) => void }): Promise<void> {
  if (jobRunning) return;
  jobRunning = true;
  try {
    if (!(await suggestionsReady())) return;
    const households = await householdsWithCalendars();
    let saved = 0, asked = 0, modelMs = 0;
    for (const householdId of households) {
      const result = await runCalendarSuggestions(householdId);
      if (!result) continue;
      saved += result.saved;
      asked += result.asked;
      modelMs += result.modelMs;
    }
    if (asked > 0 || saved > 0) log.info({ households: households.length, asked, saved, modelMs }, "Calendar ideas");
    if (Date.now() - lastPrune > 24 * 60 * 60_000) {
      lastPrune = Date.now();
      await db.delete(calendarSuggestionsTable).where(lt(calendarSuggestionsTable.eventDate, addMaintenanceDays(dateInMaintenanceTimeZone("UTC"), -ROW_KEEP_DAYS)));
      await db.delete(calendarSuggestionAnswersTable).where(lt(calendarSuggestionAnswersTable.createdAt, new Date(Date.now() - ANSWER_KEEP_DAYS * 24 * 60 * 60_000)));
    }
  } catch (err) {
    log.warn({ reason: (err as { code?: string })?.code ?? (err as Error)?.name }, "Calendar ideas job failed");
  } finally {
    jobRunning = false;
  }
}

export const CALENDAR_IDEAS_EVERY_MS = 30 * 60_000;

export function startCalendarSuggestions(log: Parameters<typeof runCalendarSuggestionsJob>[0]): void {
  const run = () => void runCalendarSuggestionsJob(log);
  // After the calendars have had time to download after a deploy.
  const first = setTimeout(run, fakeCalendar() ? 10_000 : 3 * 60_000);
  first.unref();
  const timer = setInterval(run, CALENDAR_IDEAS_EVERY_MS);
  timer.unref();
}

// ── Home ─────────────────────────────────────────────────────────────────────

export interface HomeIdeaPerson { id: number; name: string }

export interface HomeIdea {
  id: number;
  title: string;
  forWho: IdeaFor;
  /** The event, read live from the calendar (never stored). */
  eventTitle: string;
  eventDate: string;
  eventAllDay: boolean;
  /** Whom "Add as chore" gives it to (one chore each); empty = not offered. */
  kids: HomeIdeaPerson[];
  /** Who the to-do is for, when it names one parent. */
  parent: HomeIdeaPerson | null;
  dueDate: string;
}

type Row = typeof calendarSuggestionsTable.$inferSelect;
type Member = { id: number; name: string; role: string };

function firstName(name: string): string {
  return name.trim().split(/\s+/)[0] ?? name;
}

async function members(householdId: number): Promise<Member[]> {
  return db.select({ id: familyMembersTable.id, name: familyMembersTable.name, role: familyMembersTable.role })
    .from(familyMembersTable).where(eq(familyMembersTable.householdId, householdId)).orderBy(...KIDS_BY_AGE);
}

/** Today's open ideas for events still ahead, with their event's title from the live calendar. */
export async function homeIdeas(householdId: number, timeZone: string): Promise<{ available: boolean; ideas: HomeIdea[] }> {
  const today = dateInMaintenanceTimeZone(timeZone);
  let rows: Row[];
  try {
    rows = await db.select().from(calendarSuggestionsTable).where(and(
      eq(calendarSuggestionsTable.householdId, householdId),
      eq(calendarSuggestionsTable.state, "open"),
      gt(calendarSuggestionsTable.eventDate, today),
    )).orderBy(asc(calendarSuggestionsTable.eventDate), asc(calendarSuggestionsTable.id)).limit(12);
  } catch (err) {
    if (suggestionsNeedMigration(err)) return { available: false, ideas: [] };
    throw err;
  }
  if (rows.length === 0) return { available: true, ideas: [] };
  const [calendar, people] = await Promise.all([
    calendarFor(householdId).catch(() => null),
    members(householdId),
  ]);
  const events = new Map((calendar ?? []).map(event => [eventKey(householdId, event), event]));
  const kids = people.filter(person => person.role === "child");
  const parents = people.filter(person => person.role === "parent");
  return {
    available: true,
    ideas: rows.flatMap(row => {
      // An event that's gone from the calendar (cancelled, moved) takes its ideas with it.
      const event = events.get(row.eventKey);
      if (!event || event.kind !== "family") return [];
      const forKids = choreKids(row, kids, event.people.map(person => person.id));
      const namedParents = parents.filter(parent => row.memberIds.includes(parent.id));
      return [{
        id: row.id,
        title: row.title,
        forWho: row.forWho as IdeaFor,
        eventTitle: event.title.replace(/\s+/g, " ").trim().slice(0, 80),
        eventDate: row.eventDate,
        eventAllDay: event.allDay,
        kids: forKids.map(kid => ({ id: kid.id, name: firstName(kid.name) })),
        parent: namedParents.length === 1 ? { id: namedParents[0].id, name: firstName(namedParents[0].name) } : null,
        dueDate: row.dueDate,
      }];
    }),
  };
}

export type ActionResult =
  | { ok: true; made?: number }
  | { ok: false; status: number; error: string };

async function openRow(householdId: number, id: number): Promise<Row | null> {
  const [row] = await db.select().from(calendarSuggestionsTable)
    .where(and(eq(calendarSuggestionsTable.id, id), eq(calendarSuggestionsTable.householdId, householdId))).limit(1);
  return row ?? null;
}

/** The household's main home for a chore: its first house, else its first place. */
async function choreProperty(householdId: number, propertyIds: number[]): Promise<number | null> {
  if (propertyIds.length === 0) return null;
  const rows = await db.select({ id: propertiesTable.id, type: propertiesTable.type }).from(propertiesTable)
    .where(and(eq(propertiesTable.householdId, householdId), inArray(propertiesTable.id, propertyIds)))
    .orderBy(asc(propertiesTable.id));
  return (rows.find(row => row.type === "house") ?? rows[0])?.id ?? null;
}

/**
 * "Add as chore": a one-off chore per kid it's for, due the idea's day (or
 * today, if that has passed), worth 0 stars until a parent sets them (Kids →
 * Chores). The idea is marked added in the same transaction, so a double tap
 * can't make two sets.
 */
export async function addIdeaAsChore(scope: { householdId: number; propertyIds: number[] }, id: number, timeZone: string): Promise<ActionResult> {
  const today = dateInMaintenanceTimeZone(timeZone);
  const row = await openRow(scope.householdId, id);
  if (!row) return { ok: false, status: 404, error: "Not found" };
  if (row.state !== "open") return { ok: false, status: 409, error: "Already done" };
  if (row.forWho === "parents") return { ok: false, status: 400, error: "That one's for the parents" };
  const calendar = await calendarFor(scope.householdId).catch(() => null) ?? [];
  const event = calendar.find(candidate => eventKey(scope.householdId, candidate) === row.eventKey);
  const kids = choreKids(row, (await members(scope.householdId)).filter(person => person.role === "child"), event?.people.map(person => person.id) ?? ["family"]);
  if (kids.length === 0) return { ok: false, status: 400, error: "Add a child in Family first" };
  const propertyId = await choreProperty(scope.householdId, scope.propertyIds);
  if (propertyId === null) return { ok: false, status: 400, error: "Add a home first" };
  const dueDate = row.dueDate < today ? today : row.dueDate;
  return db.transaction(async tx => {
    const [claimed] = await tx.update(calendarSuggestionsTable)
      .set({ state: "added", addedAs: "chore", actedAt: new Date() })
      .where(and(eq(calendarSuggestionsTable.id, id), eq(calendarSuggestionsTable.householdId, scope.householdId), eq(calendarSuggestionsTable.state, "open")))
      .returning({ id: calendarSuggestionsTable.id });
    if (!claimed) return { ok: false, status: 409, error: "Already done" } as const;
    const chores = await tx.insert(choresTable).values(kids.map(kid => ({
      title: row.title,
      assigneeId: kid.id,
      propertyId,
      frequency: "once",
      dueDate,
      points: 0,
      status: "open",
    }))).returning({ id: choresTable.id });
    await tx.update(calendarSuggestionsTable).set({ createdChoreIds: chores.map(chore => chore.id) }).where(eq(calendarSuggestionsTable.id, id));
    return { ok: true, made: chores.length } as const;
  });
}

/**
 * "Add to-do": one item on the household's House projects list (the shared
 * parents' list that always exists, never shown to cleaners), due the idea's
 * day, for the one parent it names if it names one.
 */
export async function addIdeaAsTodo(scope: { householdId: number }, id: number, timeZone: string): Promise<ActionResult> {
  const today = dateInMaintenanceTimeZone(timeZone);
  const row = await openRow(scope.householdId, id);
  if (!row) return { ok: false, status: 404, error: "Not found" };
  if (row.state !== "open") return { ok: false, status: 409, error: "Already done" };
  const listId = await ensureHouseProjectsList(scope.householdId);
  if (listId === null) return { ok: false, status: 503, error: "To-dos turn on after the next server update" };
  const parents = (await members(scope.householdId)).filter(person => person.role === "parent" && row.memberIds.includes(person.id));
  const dueDate = row.dueDate < today ? today : row.dueDate;
  return db.transaction(async tx => {
    const [claimed] = await tx.update(calendarSuggestionsTable)
      .set({ state: "added", addedAs: "todo", actedAt: new Date() })
      .where(and(eq(calendarSuggestionsTable.id, id), eq(calendarSuggestionsTable.householdId, scope.householdId), eq(calendarSuggestionsTable.state, "open")))
      .returning({ id: calendarSuggestionsTable.id });
    if (!claimed) return { ok: false, status: 409, error: "Already done" } as const;
    const [item] = await tx.insert(todoItemsTable).values({
      listId,
      content: row.title,
      dueDate,
      assigneeId: parents.length === 1 ? parents[0].id : null,
    }).returning({ id: todoItemsTable.id });
    await tx.update(calendarSuggestionsTable).set({ createdTodoId: item.id }).where(eq(calendarSuggestionsTable.id, id));
    return { ok: true, made: 1 } as const;
  });
}

/** "Not needed": it never comes back for this event. */
export async function dismissIdea(householdId: number, id: number): Promise<ActionResult> {
  const [done] = await db.update(calendarSuggestionsTable)
    .set({ state: "dismissed", actedAt: new Date() })
    .where(and(eq(calendarSuggestionsTable.id, id), eq(calendarSuggestionsTable.householdId, householdId), eq(calendarSuggestionsTable.state, "open")))
    .returning({ id: calendarSuggestionsTable.id });
  if (done) return { ok: true };
  return (await openRow(householdId, id)) ? { ok: false, status: 409, error: "Already done" } : { ok: false, status: 404, error: "Not found" };
}

/**
 * Undo, within a couple of minutes: what Add made is deleted, but only
 * chores and to-dos nobody has ticked off meanwhile. If any of them survive,
 * the idea stays added (holding just those) and Undo answers 409, so adding
 * it again can't duplicate them.
 */
export async function undoIdea(householdId: number, id: number, now = new Date()): Promise<ActionResult> {
  return db.transaction(async tx => {
    const [row] = await tx.select().from(calendarSuggestionsTable)
      .where(and(eq(calendarSuggestionsTable.id, id), eq(calendarSuggestionsTable.householdId, householdId)))
      .for("update").limit(1);
    if (!row) return { ok: false, status: 404, error: "Not found" } as const;
    if (row.state === "open") return { ok: true } as const;
    if (!row.actedAt || now.getTime() - row.actedAt.getTime() > UNDO_WINDOW_MS) return { ok: false, status: 409, error: "Too late to undo here" } as const;
    let remainingChores: number[] = [];
    if (row.createdChoreIds.length > 0) {
      await tx.delete(choresTable).where(and(
        inArray(choresTable.id, row.createdChoreIds),
        eq(choresTable.status, "open"),
        sql`${choresTable.completedAt} IS NULL`,
      ));
      remainingChores = (await tx.select({ id: choresTable.id }).from(choresTable).where(inArray(choresTable.id, row.createdChoreIds))).map(chore => chore.id);
    }
    let todoRemains = false;
    if (row.createdTodoId !== null) {
      await tx.delete(todoItemsTable).where(and(eq(todoItemsTable.id, row.createdTodoId), eq(todoItemsTable.completed, false)));
      todoRemains = (await tx.select({ id: todoItemsTable.id }).from(todoItemsTable).where(eq(todoItemsTable.id, row.createdTodoId))).length > 0;
    }
    const outcome = undoOutcome(remainingChores, todoRemains, row.createdTodoId);
    if (!outcome.reopen) {
      await tx.update(calendarSuggestionsTable)
        .set({ createdChoreIds: outcome.choreIds, createdTodoId: outcome.todoId })
        .where(eq(calendarSuggestionsTable.id, id));
      return { ok: false, status: 409, error: "Already started, can't undo" } as const;
    }
    await tx.update(calendarSuggestionsTable)
      .set({ state: "open", addedAs: null, createdChoreIds: [], createdTodoId: null, actedAt: null })
      .where(eq(calendarSuggestionsTable.id, id));
    return { ok: true } as const;
  });
}
