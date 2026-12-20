// Wires lib/calendarPeople.ts to the database and OpenAI.
import { db, calendarEventPeopleTable, familyMembersTable } from "@workspace/db";
import { and, eq, sql } from "drizzle-orm";
import { openai } from "@workspace/integrations-openai-ai-server";
import { withAiFeature } from "./aiUsageScope";
import { createPeopleAssigner, type PeopleStore, type Person, type StoredPeople } from "./calendarPeople";
import type { SortingClient } from "./calendarSorting";

const missingTable = (err: unknown) => (err as { code?: string })?.code === "42P01"
  || (err as { cause?: { code?: string } })?.cause?.code === "42P01";

/** AI answers not touched for this long are deleted. A parent's choices stay. */
const PRUNE_AFTER_DAYS = 90;
const prunedAt = new Map<number, number>();

const dbStore: PeopleStore = {
  async load(householdId) {
    if (Date.now() - (prunedAt.get(householdId) ?? 0) > 24 * 60 * 60_000) {
      prunedAt.set(householdId, Date.now());
      await db.delete(calendarEventPeopleTable).where(and(
        eq(calendarEventPeopleTable.householdId, householdId),
        eq(calendarEventPeopleTable.assignedBy, "ai"),
        sql`${calendarEventPeopleTable.updatedAt} < now() - make_interval(days => ${PRUNE_AFTER_DAYS})`,
      )).catch(() => undefined);
    }
    const rows = await db.select({ key: calendarEventPeopleTable.eventKey, memberIds: calendarEventPeopleTable.memberIds, by: calendarEventPeopleTable.assignedBy })
      .from(calendarEventPeopleTable).where(eq(calendarEventPeopleTable.householdId, householdId))
      // Before migration 0065 the table doesn't exist: nothing stored yet.
      .catch(err => { if (missingTable(err)) return []; throw err; });
    const out = new Map<string, StoredPeople>();
    for (const row of rows) {
      if (row.by === "ai" || row.by === "parent") out.set(row.key, { memberIds: row.memberIds ?? [], by: row.by });
    }
    return out;
  },
  async save(householdId, key, value) {
    await db.insert(calendarEventPeopleTable)
      .values({ householdId, eventKey: key, memberIds: value.memberIds, assignedBy: value.by })
      .onConflictDoUpdate({
        target: [calendarEventPeopleTable.householdId, calendarEventPeopleTable.eventKey],
        set: { memberIds: value.memberIds, assignedBy: value.by, updatedAt: sql`now()` },
        // The AI never replaces a parent's choice.
        ...(value.by === "ai" ? { setWhere: sql`${calendarEventPeopleTable.assignedBy} = 'ai'` } : {}),
      });
  },
  async remove(householdId, key) {
    await db.delete(calendarEventPeopleTable)
      .where(and(eq(calendarEventPeopleTable.householdId, householdId), eq(calendarEventPeopleTable.eventKey, key)));
  },
};

const client: SortingClient = {
  chat: {
    completions: {
      // Named for the AI usage card, whichever request needed the calendar (lib/aiUsageScope.ts).
      create: (body, options) => withAiFeature("calendar-people", () => openai.chat.completions.create(
        body as unknown as Parameters<typeof openai.chat.completions.create>[0] & { stream?: false },
        options,
      )) as unknown as ReturnType<SortingClient["chat"]["completions"]["create"]>,
    },
  },
};

export const peopleAssigner = createPeopleAssigner({
  client: () => client,
  store: dbStore,
  // Only the kind of failure, never event text.
  warn: (message, code) => console.warn(message, code),
});

export interface HouseholdPerson extends Person { color: string; initials: string }

/** The household's people, for assigning events and colouring them. */
export async function householdPeople(householdId: number): Promise<HouseholdPerson[]> {
  const rows = await db.select({
    id: familyMembersTable.id,
    name: familyMembersTable.name,
    role: familyMembersTable.role,
    color: familyMembersTable.color,
    initials: familyMembersTable.avatarInitials,
  }).from(familyMembersTable).where(eq(familyMembersTable.householdId, householdId));
  return rows.sort((a, b) => a.id - b.id).slice(0, 30);
}
