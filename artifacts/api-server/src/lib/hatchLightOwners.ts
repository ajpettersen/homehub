// Whose Hatch light is whose (Kids → Alarms → "Whose light?", migration 0127).
// Hatch doesn't know, so a parent says. Keyed by the light's opaque id (an HMAC
// of its MAC address, hatchDeviceKey in hatchClient.ts): the MAC is never stored.
// Until 0127 is applied, every light simply has no owner and saving answers 503.

import { and, eq } from "drizzle-orm";
import { db, familyMembersTable, hatchLightOwnersTable } from "@workspace/db";
import { isMissingTable } from "./dbErrors";

export interface HatchLightOwner {
  memberId: number;
  name: string;
  color: string;
  role: string;
}

/** The household's light owners by device id. Empty (never throws) before 0127 is applied. */
export async function loadHatchLightOwners(householdId: number): Promise<Map<string, HatchLightOwner>> {
  try {
    const rows = await db.select({
      deviceKey: hatchLightOwnersTable.deviceKey,
      memberId: familyMembersTable.id,
      name: familyMembersTable.name,
      color: familyMembersTable.color,
      role: familyMembersTable.role,
    }).from(hatchLightOwnersTable)
      .innerJoin(familyMembersTable, and(
        eq(familyMembersTable.id, hatchLightOwnersTable.familyMemberId),
        eq(familyMembersTable.householdId, hatchLightOwnersTable.householdId),
      ))
      .where(eq(hatchLightOwnersTable.householdId, householdId));
    return new Map(rows.map(row => [row.deviceKey, { memberId: row.memberId, name: row.name, color: row.color, role: row.role }]));
  } catch (err) {
    if (isMissingTable(err)) return new Map();
    throw err;
  }
}

/** Thrown when 0127 hasn't been applied yet. */
export class HatchOwnersNeedMigration extends Error { override name = "HatchOwnersNeedMigration"; }

const DEVICE_KEY = /^[A-Za-z0-9_-]{16,64}$/;
export function isHatchDeviceKey(value: unknown): value is string {
  return typeof value === "string" && DEVICE_KEY.test(value);
}

/**
 * Sets (or clears, with null) whose light this is. The member must be a person
 * (not a pet) in the same household; returns false when they aren't.
 */
export async function setHatchLightOwner(householdId: number, deviceKey: string, memberId: number | null): Promise<boolean> {
  try {
    if (memberId === null) {
      await db.delete(hatchLightOwnersTable).where(and(eq(hatchLightOwnersTable.householdId, householdId), eq(hatchLightOwnersTable.deviceKey, deviceKey)));
      return true;
    }
    const [member] = await db.select({ role: familyMembersTable.role }).from(familyMembersTable)
      .where(and(eq(familyMembersTable.id, memberId), eq(familyMembersTable.householdId, householdId))).limit(1);
    if (!member || member.role === "pet") return false;
    await db.insert(hatchLightOwnersTable)
      .values({ householdId, deviceKey, familyMemberId: memberId })
      .onConflictDoUpdate({ target: [hatchLightOwnersTable.householdId, hatchLightOwnersTable.deviceKey], set: { familyMemberId: memberId, updatedAt: new Date() } });
    return true;
  } catch (err) {
    if (isMissingTable(err)) throw new HatchOwnersNeedMigration("0127");
    throw err;
  }
}

/** The household's people for the picker: everyone but pets, kids first (oldest first), then parents. */
export async function hatchOwnerChoices(householdId: number): Promise<Array<{ id: number; name: string; color: string; role: string }>> {
  const rows = await db.select({ id: familyMembersTable.id, name: familyMembersTable.name, color: familyMembersTable.color, role: familyMembersTable.role, birthDate: familyMembersTable.birthDate })
    .from(familyMembersTable).where(eq(familyMembersTable.householdId, householdId));
  return rows
    .filter(row => row.role !== "pet")
    .sort((a, b) => (a.role === b.role ? (a.birthDate ?? "9999").localeCompare(b.birthDate ?? "9999") || a.name.localeCompare(b.name) : a.role === "child" ? -1 : 1))
    .map(({ id, name, color, role }) => ({ id, name, color, role }));
}
