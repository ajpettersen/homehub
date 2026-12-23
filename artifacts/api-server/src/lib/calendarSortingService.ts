// Wires lib/calendarSorting.ts to the database and OpenAI, and gives the wall
// screen (summary and voice) its calendar with each event marked family or
// work, and work events left out when the household turned on "Wall screen
// shows family events only".
import { db, calendarEventSortsTable, kioskCalendarFilterTable } from "@workspace/db";
import { and, eq, sql } from "drizzle-orm";
import { openai } from "@workspace/integrations-openai-ai-server";
import { createCalendarSorter, isStillUpcoming, type EventKind, type SortExample, type SortStore, type SortedBy, type SortingClient, type StoredSort } from "./calendarSorting";
import { CALENDAR_SORT_EXAMPLES_PURPOSE, decryptSecret, encryptSecret } from "./hatchCrypto";
import { collapseDuplicateParents, collapseIds, isWholeFamily, mergeDuplicates, type AssignedBy } from "./calendarPeople";
import { getFamilyColor } from "./familyColor";
import { DEFAULT_THEME_ID, THEME_FAMILY_COLORS } from "./householdTheme";
import { householdPeople, peopleAssigner, type HouseholdPerson } from "./calendarPeopleService";
import { CALENDAR_WAIT_MS, getKioskCalendar, type KioskCalendarEvent } from "./kioskFeeds";
import type { CalendarSource } from "./kioskFeedSettings";
import { loadSeriesSettings, type SeriesSettings } from "./calendarSeriesSettings";
import { seriesKeysFor, whoKeysFor } from "./calendarWho";

/** How long the wall screen waits for the AI; later answers are used on its next refresh. */
const SCREEN_SORT_WAIT_MS = 1_500;
/** Settings can wait longer, so a parent sees real answers. */
const SETTINGS_WAIT_MS = 8_000;
const SETTINGS_LIST_MAX = 60;

/** Before migration 0090 the `example` column doesn't exist: sorting works, without examples. */
const missingColumn = (err: unknown) => (err as { code?: string })?.code === "42703"
  || (err as { cause?: { code?: string } })?.cause?.code === "42703";

function exampleSecret(): string | null {
  return process.env.SESSION_SECRET?.trim() || null;
}

/**
 * A corrected event's title and calendar, encrypted together for the table,
 * bound to its row (household and key): copied to another row it won't open.
 */
function sealExample(householdId: number, key: string, example: SortExample | null | undefined): string | null {
  const secret = exampleSecret();
  if (!example || !secret) return null;
  return encryptSecret(JSON.stringify({ row: `${householdId}:${key}`, title: example.title, calendar: example.calendar }), secret, CALENDAR_SORT_EXAMPLES_PURPOSE);
}

function openExample(householdId: number, key: string, sealed: string | null | undefined): SortExample | null {
  const secret = exampleSecret();
  if (!sealed || !secret) return null;
  const plain = decryptSecret(sealed, secret, CALENDAR_SORT_EXAMPLES_PURPOSE);
  if (!plain) return null;
  try {
    const parsed = JSON.parse(plain) as { row?: unknown; title?: unknown; calendar?: unknown };
    if (parsed.row !== `${householdId}:${key}`) return null;
    return typeof parsed.title === "string" ? { title: parsed.title, calendar: typeof parsed.calendar === "string" ? parsed.calendar : "" } : null;
  } catch {
    return null;
  }
}

const missingTable = (err: unknown) => (err as { code?: string; cause?: { code?: string } })?.code === "42P01"
  || (err as { cause?: { code?: string } })?.cause?.code === "42P01";

/** AI sorts not touched for this long are deleted (titles of past one-off events). Corrections stay. */
const PRUNE_AFTER_DAYS = 90;
/** How long a correction's title is kept as an example (from when it was made). */
const EXAMPLE_KEEP_DAYS = 90;
const prunedAt = new Map<number, number>();

export const dbStore: SortStore = {
  async load(householdId) {
    if (Date.now() - (prunedAt.get(householdId) ?? 0) > 24 * 60 * 60_000) {
      prunedAt.set(householdId, Date.now());
      await db.delete(calendarEventSortsTable).where(and(
        eq(calendarEventSortsTable.householdId, householdId),
        eq(calendarEventSortsTable.sortedBy, "ai"),
        sql`${calendarEventSortsTable.updatedAt} < now() - make_interval(days => ${PRUNE_AFTER_DAYS})`,
      )).catch(() => undefined);
      // A correction's kept title lasts 90 days; the correction itself stays.
      await db.execute(sql`UPDATE calendar_event_sorts SET example = NULL
        WHERE household_id = ${householdId} AND sorted_by = 'parent' AND example IS NOT NULL
          AND updated_at < now() - make_interval(days => ${EXAMPLE_KEEP_DAYS})`).catch(() => undefined);
    }
    const columns = { key: calendarEventSortsTable.eventKey, kind: calendarEventSortsTable.kind, by: calendarEventSortsTable.sortedBy, at: calendarEventSortsTable.updatedAt };
    const where = eq(calendarEventSortsTable.householdId, householdId);
    const rows: Array<{ key: string; kind: string; by: string; at: Date; example?: string | null }> = await db
      .select({ ...columns, example: calendarEventSortsTable.example }).from(calendarEventSortsTable).where(where)
      .catch(async err => {
        if (missingColumn(err)) return db.select(columns).from(calendarEventSortsTable).where(where);
        throw err;
      })
      // Before migration 0053 the table doesn't exist: nothing stored yet.
      .catch(err => { if (missingTable(err)) return []; throw err; });
    const sorts = new Map<string, StoredSort>();
    for (const row of rows) {
      if ((row.kind !== "family" && row.kind !== "work") || (row.by !== "ai" && row.by !== "parent")) continue;
      sorts.set(row.key, {
        kind: row.kind,
        by: row.by,
        // Only a parent's correction has an example.
        example: row.by === "parent" ? openExample(householdId, row.key, row.example) : null,
        at: row.at ? new Date(row.at).getTime() : 0,
      });
    }
    return sorts;
  },
  async save(householdId, key, sort) {
    // Titles are kept for a parent's corrections only, never for AI sorts.
    const example = sort.by === "parent" ? sealExample(householdId, key, sort.example) : null;
    await db.insert(calendarEventSortsTable)
      .values({ householdId, eventKey: key, kind: sort.kind, sortedBy: sort.by, example })
      .onConflictDoUpdate({
        target: [calendarEventSortsTable.householdId, calendarEventSortsTable.eventKey],
        set: { kind: sort.kind, sortedBy: sort.by, updatedAt: sql`now()`, example },
        // The AI never replaces a parent's correction.
        ...(sort.by === "ai" ? { setWhere: sql`${calendarEventSortsTable.sortedBy} = 'ai'` } : {}),
      })
      .catch(async err => {
        if (!missingColumn(err)) throw err;
        // Before migration 0090: Drizzle names every schema column, so save without it by hand.
        await db.execute(sql`
          INSERT INTO calendar_event_sorts (household_id, event_key, kind, sorted_by)
          VALUES (${householdId}, ${key}, ${sort.kind}, ${sort.by})
          ON CONFLICT (household_id, event_key) DO UPDATE SET kind = EXCLUDED.kind, sorted_by = EXCLUDED.sorted_by, updated_at = now()
          ${sort.by === "ai" ? sql`WHERE calendar_event_sorts.sorted_by = 'ai'` : sql``}`);
      });
  },
  async saveExample(householdId, key, example) {
    const sealed = sealExample(householdId, key, example);
    if (!sealed) return;
    await db.update(calendarEventSortsTable).set({ example: sealed }).where(and(
      eq(calendarEventSortsTable.householdId, householdId),
      eq(calendarEventSortsTable.eventKey, key),
      eq(calendarEventSortsTable.sortedBy, "parent"),
      sql`${calendarEventSortsTable.example} IS NULL`,
    )).catch(err => { if (!missingColumn(err)) throw err; });
  },
  async remove(householdId, key) {
    await db.delete(calendarEventSortsTable)
      .where(and(eq(calendarEventSortsTable.householdId, householdId), eq(calendarEventSortsTable.eventKey, key)));
  },
};

// The SDK's overloads, adapted to the small shape calendarSorting.ts uses.
const sortingClient: SortingClient = {
  chat: {
    completions: {
      create: (body, options) => openai.chat.completions.create(
        body as unknown as Parameters<typeof openai.chat.completions.create>[0] & { stream?: false },
        options,
      ) as unknown as ReturnType<SortingClient["chat"]["completions"]["create"]>,
    },
  },
};

export const calendarSorter = createCalendarSorter({
  client: () => sortingClient,
  store: dbStore,
  // Only the kind of failure, never event titles.
  warn: (message, code) => console.warn(message, code),
});

/**
 * Whether the wall screen (and the app's calendar) shows family events only.
 * On unless a household admin turned it off: work stuff isn't for the kitchen.
 */
export async function getFamilyOnly(householdId: number): Promise<boolean> {
  const row = await db.select({ familyOnly: kioskCalendarFilterTable.familyOnly })
    .from(kioskCalendarFilterTable).where(eq(kioskCalendarFilterTable.householdId, householdId))
    .then(rows => rows[0] ?? null)
    .catch(err => {
      // Before migration 0053 the table doesn't exist yet: the default.
      if (!missingTable(err)) console.error("Failed to read the family events setting", (err as { code?: string })?.code ?? (err as Error)?.name);
      return null;
    });
  return row?.familyOnly ?? true;
}

export async function saveFamilyOnly(householdId: number, familyOnly: boolean): Promise<void> {
  const updatedAt = new Date();
  await db.insert(kioskCalendarFilterTable)
    .values({ householdId, familyOnly, updatedAt })
    .onConflictDoUpdate({ target: kioskCalendarFilterTable.householdId, set: { familyOnly, updatedAt } });
}

/** A person an event is for, as the screen and app draw them. */
export interface EventPerson { id: string; name: string; color: string; initials: string }

/**
 * An event as the wall screen, the app and voice get it: only these fields
 * (never the description, attendees or hashes the server read).
 */
export interface ScreenCalendarEvent {
  id: string;
  title: string;
  start: string;
  end: string | null;
  allDay: boolean;
  /** The first calendar it came from. */
  calendar: string;
  /** Every calendar it came from, when the same event was on more than one. */
  calendars: string[];
  kind: EventKind;
  /** Who it's for, in their colours; empty for everyone or unknown. */
  people: EventPerson[];
  /** A parent's travel time for this event's series ("Leave by 3:40"); null = none set. */
  travelMinutes: number | null;
  /** A parent marked this event's series "count down to this". */
  countDown: boolean;
}

/** One shown event plus what only the server keeps: every copy's series and how its people were picked. */
interface BuiltEvent { event: ScreenCalendarEvent; seriesKeys: string[]; peopleBy: AssignedBy | undefined }

/**
 * The calendar the wall screen shows and the voice talks about, each event
 * marked family or work (the screen shows work ones quieter) and with the
 * people it's for. With the switch on, only family ones. The same event on
 * several calendars shows once, with everyone's people. Anything not sorted
 * yet counts as family; anything not read yet falls back to names in its
 * title. Both AI steps are bounded by their caches and daily caps.
 */
export async function getWallScreenCalendar(
  householdId: number,
  sources: CalendarSource[],
  days?: number,
  waitMs = CALENDAR_WAIT_MS,
  // "months": the app's month view (appMonthsWindow), sorted and assigned from what's already
  // known only, so the longer window never spends the household's daily AI calls.
  window: "screen" | "months" = "screen",
): Promise<{ events: ScreenCalendarEvent[]; errors: string[]; pending: string[] }> {
  const built = await buildCalendar(householdId, sources, days, waitMs, window);
  // Only the whitelisted event: never the series keys or how people were picked.
  return { events: built.events.map(entry => entry.event), errors: built.errors, pending: built.pending };
}

/** A person a parent can pick in the app's event details sheet. */
export interface WhoPerson { id: number; name: string; color: string; initials: string; role: "parent" | "child" }

/**
 * An event as the signed-in app's Calendar gets it: the wall screen's fields,
 * plus, for someone who may choose who it's for, one opaque key per copy
 * (lib/calendarWho.ts) and whether a parent's choice is in force. Never the
 * series keys themselves (they hold a hash of the calendar link).
 */
export type AppCalendarEvent = ScreenCalendarEvent & { whoKeys?: string[]; peopleChosen?: boolean };

/**
 * The app's Calendar (`/api/app/calendar`): the same events as the wall
 * screen. With `canChoose` (a household admin, as Settings' people route),
 * each event carries its who keys and `who` lists the people to pick from:
 * parents and kids, duplicates shown once, kids first.
 */
export async function getAppCalendar(
  householdId: number,
  sources: CalendarSource[],
  window: "screen" | "months",
  canChoose: boolean,
): Promise<{ events: AppCalendarEvent[]; errors: string[]; pending: string[]; who?: { people: WhoPerson[]; familyColor: string } }> {
  const built = await buildCalendar(householdId, sources, undefined, CALENDAR_WAIT_MS, window);
  if (!canChoose) return { events: built.events.map(entry => entry.event), errors: built.errors, pending: built.pending };
  const people = built.people
    .filter((person): person is HouseholdPerson & { role: "parent" | "child" } => person.role === "parent" || person.role === "child")
    .sort((a, b) => (a.role === b.role ? a.id - b.id : a.role === "child" ? -1 : 1))
    .map(person => ({ id: person.id, name: person.name, color: person.color, initials: person.initials, role: person.role }));
  return {
    events: built.events.map(entry => ({
      ...entry.event,
      whoKeys: whoKeysFor(householdId, entry.seriesKeys),
      peopleChosen: entry.peopleBy === "parent",
    })),
    errors: built.errors,
    pending: built.pending,
    who: { people, familyColor: built.familyColor },
  };
}

async function buildCalendar(
  householdId: number,
  sources: CalendarSource[],
  days: number | undefined,
  waitMs: number,
  window: "screen" | "months",
): Promise<{ events: BuiltEvent[]; errors: string[]; pending: string[]; people: HouseholdPerson[]; familyColor: string }> {
  const started = Date.now();
  const askAi = window === "screen";
  const [calendar, familyOnly, people, familyColor, seriesSettings] = await Promise.all([
    getKioskCalendar(sources, days, waitMs, window),
    getFamilyOnly(householdId),
    householdPeople(householdId).catch(() => [] as HouseholdPerson[]),
    getFamilyColor(householdId).catch(() => THEME_FAMILY_COLORS[DEFAULT_THEME_ID]),
    // Travel times and countdowns are extras: without them the calendar still shows.
    loadSeriesSettings(householdId).catch(() => new Map<string, SeriesSettings>()),
  ]);
  const remaining = () => waitMs - (Date.now() - started);
  // Stay inside the screen's overall wait where possible (PR #19: never sit on Loading).
  const sortWait = Math.max(250, Math.min(SCREEN_SORT_WAIT_MS, remaining()));
  const sorted = await calendarSorter.sort(householdId, sources, calendar.events, sortWait, askAi)
    .catch(() => calendar.events.map(event => ({ event, kind: "family" as EventKind, by: "unsorted" as SortedBy })));
  const shown = sorted.filter(result => !familyOnly || result.kind === "family");

  // Who each is for. Work events aren't sent to the AI (they fall back to names).
  const peopleWait = Math.max(250, Math.min(SCREEN_SORT_WAIT_MS, remaining()));
  const kindOf = new Map(shown.map(result => [result.event, result.kind]));
  const assigned = await peopleAssigner.assign(householdId, people, shown.map(result => result.event), peopleWait, event => kindOf.get(event) === "family", askAi)
    .catch(() => shown.map(() => ({ memberIds: [] as number[], by: "none" as AssignedBy })));

  // "AJ" and "AJ Pettersen" show as one person until a parent merges them.
  // Each shown event's series settings, by event id (merged events keep the first's id).
  const settingsById = new Map(shown.flatMap(result => {
    const found = seriesSettings.get(result.event.seriesKey);
    return found ? [[result.event.id, found] as const] : [];
  }));
  const shownPeople = collapseDuplicateParents(people);
  const byId = new Map(shownPeople.people.map(person => [person.id, person]));
  const merged = mergeDuplicates(shown.map((result, index) => ({
    id: result.event.id,
    title: result.event.title,
    start: result.event.start,
    end: result.event.end,
    allDay: result.event.allDay,
    calendar: result.event.calendar,
    kind: result.kind,
    people: collapseIds(assigned[index]?.memberIds ?? [], shownPeople.idOf),
    peopleBy: assigned[index]?.by,
    seriesKey: result.event.seriesKey,
  })));
  const events: BuiltEvent[] = merged.map(event => ({
    seriesKeys: event.seriesKeys,
    peopleBy: event.peopleBy,
    // A whitelist: only these fields ever leave the server.
    event: {
      id: event.id,
      title: event.title,
      start: event.start,
      end: event.end,
      allDay: event.allDay,
      calendar: event.calendar,
      calendars: event.calendars,
      kind: event.kind,
      travelMinutes: settingsById.get(event.id)?.travelMinutes ?? null,
      countDown: settingsById.get(event.id)?.countDown ?? false,
      // The whole family shows once, in the Family colour; otherwise the main person comes first.
      people: isWholeFamily(event.people, shownPeople.people)
        ? [{ id: "family", name: "Family", color: familyColor, initials: "F" }]
        : event.people.flatMap(id => {
          const person = byId.get(id);
          return person ? [{ id: String(person.id), name: person.name, color: person.color, initials: person.initials }] : [];
        }),
    },
  }));
  return { events, errors: calendar.errors, pending: calendar.pending, people: shownPeople.people, familyColor };
}

export interface SortedEventSummary {
  key: string;
  title: string;
  start: string;
  allDay: boolean;
  calendar: string;
  kind: EventKind;
  by: SortedBy;
  /** For choosing who it's for: the event series' key, its people and how they were picked. */
  seriesKey: string;
  people: number[];
  peopleBy: AssignedBy;
  /** The series' travel time and countdown (calendarSeriesSettings.ts). */
  travelMinutes: number | null;
  countDown: boolean;
}

/** For Settings: how the next two weeks' events were sorted, one row per title and calendar. */
export async function listSortedEvents(householdId: number, sources: CalendarSource[], timeZone = "UTC"): Promise<{ events: SortedEventSummary[]; pending: string[]; errors: string[] }> {
  if (sources.length === 0) return { events: [], pending: [], errors: [] };
  const calendar = await getKioskCalendar(sources, 14, SETTINGS_WAIT_MS);
  const now = Date.now();
  // "Today" is the household's day (Settings sends its time zone), not the server's.
  const upcoming = calendar.events.filter(event => isStillUpcoming(event, now, timeZone));
  const seen = new Set<string>();
  const unique = upcoming.filter(event => !seen.has(event.sortKey) && seen.add(event.sortKey));
  const sorted = await calendarSorter.sort(householdId, sources, unique, SETTINGS_WAIT_MS);
  // Everything hidden comes first, so a parent can always see and correct it.
  const hiddenFirst = [...sorted.filter(result => result.kind === "work"), ...sorted.filter(result => result.kind !== "work")]
    .slice(0, SETTINGS_LIST_MAX);
  // Corrections from before titles were kept get theirs now, from the feed.
  await Promise.all(hiddenFirst.filter(result => result.by === "parent").map(({ event }) =>
    calendarSorter.rememberExample(householdId, event.sortKey, { title: event.title, calendar: event.calendar })
      .catch(err => console.warn("Couldn't keep a corrected title", (err as { code?: string })?.code ?? (err as Error)?.name))));
  const [people, seriesSettings] = await Promise.all([
    householdPeople(householdId).catch(() => [] as HouseholdPerson[]),
    loadSeriesSettings(householdId).catch(() => new Map<string, SeriesSettings>()),
  ]);
  const kindOf = new Map(hiddenFirst.map(result => [result.event, result.kind]));
  const assigned = await peopleAssigner.assign(householdId, people, hiddenFirst.map(result => result.event), SETTINGS_WAIT_MS, event => kindOf.get(event) === "family")
    .catch(() => hiddenFirst.map(() => ({ memberIds: [] as number[], by: "none" as AssignedBy })));
  return {
    events: hiddenFirst.map(({ event, kind, by }, index) => ({
      key: event.sortKey, title: event.title, start: event.start, allDay: event.allDay, calendar: event.calendar, kind, by,
      seriesKey: event.seriesKey, people: assigned[index]?.memberIds ?? [], peopleBy: assigned[index]?.by ?? "none",
      travelMinutes: seriesSettings.get(event.seriesKey)?.travelMinutes ?? null,
      countDown: seriesSettings.get(event.seriesKey)?.countDown ?? false,
    })),
    pending: calendar.pending,
    errors: calendar.errors,
  };
}

/** Whether `key` is the series key of one of the household's current events (so choices can't fill the table with junk). */
export async function isCurrentSeriesKey(sources: CalendarSource[], key: string): Promise<boolean> {
  if (sources.length === 0) return false;
  const calendar = await getKioskCalendar(sources, 14, SETTINGS_WAIT_MS);
  return calendar.events.some(event => event.seriesKey === key);
}

/**
 * The series keys behind the app's who keys (lib/calendarWho.ts), among the
 * household's current events: the week's window first, then the month view's
 * (both cached), so an event seen in either can be chosen for. Null when any
 * key isn't a current event's.
 */
export async function seriesKeysForWhoKeys(householdId: number, sources: CalendarSource[], whoKeys: string[]): Promise<string[] | null> {
  if (sources.length === 0) return null;
  const current = new Set<string>();
  for (const window of ["screen", "months"] as const) {
    const calendar = await getKioskCalendar(sources, 14, SETTINGS_WAIT_MS, window);
    for (const event of calendar.events) current.add(event.seriesKey);
    const found = seriesKeysFor(householdId, whoKeys, current);
    if (found) return found;
  }
  return null;
}

/**
 * The current event with sort key `key` (so corrections can't fill the table
 * with junk), as its title and calendar for the kept example; null if none.
 * The title comes from the feed the server read, never from the browser.
 */
export async function findCurrentEvent(sources: CalendarSource[], key: string): Promise<SortExample | null> {
  if (sources.length === 0) return null;
  const calendar = await getKioskCalendar(sources, 14, SETTINGS_WAIT_MS);
  const event = calendar.events.find(item => item.sortKey === key);
  return event ? { title: event.title, calendar: event.calendar } : null;
}
