import { db, familyMembersTable, householdAnniversariesTable } from "@workspace/db";
import { and, eq, inArray } from "drizzle-orm";
import { nullIfMissingTable } from "./dbErrors";

export interface Anniversary { date: string; partners: Array<{ id: number; name: string }> }

/** The household's anniversary with its partners' names (parents still in the household only); null if none or before 0122. */
export async function loadAnniversary(householdId: number): Promise<Anniversary | null> {
  const rows = await nullIfMissingTable(db.select().from(householdAnniversariesTable)
    .where(eq(householdAnniversariesTable.householdId, householdId)).limit(1));
  const row = rows?.[0];
  if (!row) return null;
  // Distinct: a member merge can leave both columns on the kept parent.
  const ids = [...new Set([row.partnerAId, row.partnerBId].filter((id): id is number => typeof id === "number"))];
  const members = ids.length === 0 ? [] : await db.select({ id: familyMembersTable.id, name: familyMembersTable.name })
    .from(familyMembersTable)
    .where(and(inArray(familyMembersTable.id, ids), eq(familyMembersTable.householdId, householdId)));
  const byId = new Map(members.map(member => [member.id, member]));
  return { date: row.onDate, partners: ids.flatMap(id => byId.get(id) ?? []) };
}

/** Saves (or clears, with date null). Both ids must be parents in this household. Returns false if one isn't. */
export async function saveAnniversary(householdId: number, date: string | null, partnerIds: [number, number] | null): Promise<boolean> {
  if (date === null || partnerIds === null) {
    await db.delete(householdAnniversariesTable).where(eq(householdAnniversariesTable.householdId, householdId));
    return true;
  }
  const parents = await db.select({ id: familyMembersTable.id }).from(familyMembersTable).where(and(
    inArray(familyMembersTable.id, partnerIds),
    eq(familyMembersTable.householdId, householdId),
    eq(familyMembersTable.role, "parent"),
  ));
  if (parents.length !== 2) return false;
  const values = { onDate: date, partnerAId: partnerIds[0], partnerBId: partnerIds[1] };
  await db.insert(householdAnniversariesTable).values({ householdId, ...values })
    .onConflictDoUpdate({ target: householdAnniversariesTable.householdId, set: { ...values, updatedAt: new Date() } });
  return true;
}
